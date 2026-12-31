/**
 * The seat runner's per-site data and snippets (card r1, commit 2; plan 75fd8b2). Each site's snippets are run in a DOM
 * built from its own selectors (jsdom, innerText as textContent), so a snippet that does not parse, or a selector its
 * snippet cannot find, fails here; the live test is each catalog reading's `check`. Pure helpers: FNV-1a as the page
 * computes it, the canonical form, the one composed message, pieces under a limit, the snippet result's shape, the
 * wrappers the x3 replies carried, and a reply joined from its slices.
 */
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { moreOf, SITE_DRIVERS, type SiteDriver } from "../src/seats/sites.ts";
import { innerTextOf, installPage, PICKERS } from "./fixtures/seats/pickers.ts";
import { readingSnippets, readModes } from "../src/seats/read.ts";
import { turnAllowed } from "../src/seats/turn.ts";
import { canon, compose, gateForm, gateLength, copyAgrees, copySurplus, markdownShown, fnv1a, joinReply, READING_FNS, TURN_FNS, parseSnippet, pieces, SLICE, heldBack, replySlices, snippetsFor, stripWrapper, unreadKind, withoutIconLines } from "../src/seats/snippets.ts";

/** A page holding what the site's selectors look for, as the readings found it. */
const PAGES: Record<string, { url: string; body: (reply: string) => string }> = {
  "chatgpt.com": {
    url: "https://chatgpt.com/?temporary-chat=true",
    // As measured in x6b (11 November 2026): the ProseMirror box, aria "Send", the reply's markdown element.
    body: (reply) => `<div class="ProseMirror" role="textbox" contenteditable="true" aria-label="Ask ChatGPT"></div><button aria-label="Select ChatGPT model">Thinking effort 5.6 High</button><button aria-label="Send"></button><div data-content-search-unit-key="fallback-turn-0:1:assistant">ChatGPT said:<div data-markdown-text-style="assistant-message">${reply}</div></div>`,
  },
  "gemini.google.com": {
    url: "https://gemini.google.com/app",
    body: (reply) => `<div class="ql-editor" contenteditable="true"></div><button aria-label="Open mode picker, currently Flash">Flash</button><button aria-label="Send message">Send</button><p>Just stopping by?</p><model-response>${reply}</model-response>`,
  },
  "claude.ai": {
    url: "https://claude.ai/new",
    body: (reply) => `<div contenteditable="true" role="textbox" data-testid="chat-input" aria-label="Write your prompt to Claude"></div><button aria-label="Model: Haiku 5.5 Low">Haiku 5.5 Low</button><button aria-label="Send message"></button><p>You’re incognito</p><div data-is-streaming="false">${reply}</div>`,
  },
};

function page(site: SiteDriver, reply = "a reply", body?: string) {
  const dom = new JSDOM(`<!doctype html><body>${body ?? PAGES[site.site]!.body(reply)}</body>`, { url: PAGES[site.site]!.url, runScripts: "outside-only" });
  // Card au-c: innerText as a page gives it, a line break between block children (test/fixtures/seats/pickers.ts).
  Object.defineProperty(dom.window.HTMLElement.prototype, "innerText", { get(this: HTMLElement) { return innerTextOf(this); }, configurable: true });
  // jsdom lays nothing out (card n2): an element has a box unless it or an ancestor is hidden or display: none.
  dom.window.Element.prototype.getClientRects = function (this: Element) {
    return (this.closest('[hidden],[style*="display: none"]') ? [] : [{}]) as unknown as DOMRectList;
  };
  const run = (code: string) => parseSnippet(String(dom.window.eval(code)));
  // Card n1: the menu's calls begin with "await" (the browser tool's top-level await); here the promise is awaited.
  const runA = async (code: string) => {
    expect(code.startsWith("await ")).toBe(true);
    return parseSnippet(String(await (dom.window.eval(code.slice("await ".length)) as Promise<string>)));
  };
  return { dom, run, runA };
}

// Card n4 (16:42Z to 18:10Z, 23 November): chatgpt.com keeps hidden copies of its controls mounted; its box's form is 15
// levels up; a turn's label came from a hidden checked radio (turn 201); its model button shows only the effort.
describe("the first shown match, the nearest form, and the labels a reading reads (card n4)", () => {
  const chatgpt = SITE_DRIVERS["chatgpt.com"];
  const deep = (inner: string, n: number) => "<div>".repeat(n) + inner + "</div>".repeat(n);
  it("takes the first shown box, never a hidden one, and reads the box's form however far up", () => {
    const body = `<div hidden><div contenteditable="true">hidden</div></div><form><button aria-label="Add photos &amp; files"></button>${deep('<div contenteditable="true" role="textbox"></div>', 15)}</form>`;
    const { dom, run } = page(chatgpt, "r", body);
    const s = snippetsFor(chatgpt);
    expect(run(s.focus)).toEqual({ seat: "focus", ok: true });
    expect(dom.window.document.activeElement?.getAttribute("role")).toBe("textbox");
    expect(run(s.box)).toMatchObject({ seat: "box", len: 0, act: 1 });
    expect((run(s.chipsCode) as { items: unknown[] }).items).toEqual([["Add photos & files", "", null]]);
    expect(run(s.signCode)).toMatchObject({ seat: "sign", box: true });
    expect(page(chatgpt, "r", '<div hidden><div contenteditable="true"></div></div>').run(s.signCode)).toMatchObject({ seat: "sign", box: false });
  });

  it("reads the open picker's shown items only: a hidden checked radio is never the label", () => {
    const body = '<nav><div role="menu" hidden><div role="menuitemradio" aria-checked="true">By project</div></div></nav><div role="menu"><div role="menuitemradio" aria-checked="true">GPT-5.6 Sol</div><div role="menuitem">Medium</div></div>';
    const s = snippetsFor(chatgpt);
    expect(page(chatgpt, "r", body).run(s.picked!)).toEqual({ seat: "picked", checked: ["GPT-5.6 Sol"], items: ["Medium"], slider: null, line: null });
  });

  it("gives the reading the model button's, the effort control's and the plan's labels, null where none is shown", () => {
    const body = '<form><button aria-label="Select ChatGPT model"><span>Medium</span></button><button data-composer-navigation-target="reasoning" data-selected-reasoning-effort="medium">Medium</button></form>';
    const named = snippetsFor(chatgpt, "__s_ab12cd34", READING_FNS);
    const p = page(chatgpt, "r", body);
    p.run(named.boot!);
    // Card n6: chatgpt.com's effort control is its model button; the labels code reads it once.
    expect(p.run(named.labels)).toEqual({ seat: "labels", model: "Medium", effort: null, plan: null });
    const gemini = SITE_DRIVERS["gemini.google.com"];
    const g = snippetsFor(gemini, "__s_ab12cd34", READING_FNS);
    const q = page(gemini, "r", "<p>no controls</p>");
    q.run(g.boot!);
    expect(q.run(g.labels)).toEqual({ seat: "labels", model: null, effort: null, plan: null });
  });

  it("reads citations and links inside the last reply only: pills on the page are never the reply's", () => {
    const body = `${'<span data-pill="">a site</span>'.repeat(21)}<a href="https://page.example/">a page link</a><div data-markdown-text-style="assistant-message">The answer <span data-pill="">cited</span> with <a href="https://cited.example/a">a link</a>.</div>`;
    const p = page(chatgpt, "r", body);
    const s = snippetsFor(chatgpt);
    // Card n5: the reply's pills counted beside its anchors, never the page's.
    expect(p.run(s.linksCode)).toEqual({ seat: "links", items: [["https://cited.example/a", "a link"]], count: 1, pills: 1 });
    expect(p.run(s.replySum)).toMatchObject({ seat: "reply_sum", len: "The answer with a link.".length });
  });
});

// Card n3 (turns 198 and 199): gemini's bootstrap was miscopied at character 5,481, at the ternary in reportSum; it reads
// the report plainly now, and an ordinary turn's bootstrap does not carry it.
describe("gemini's report read, written plainly (card n3)", () => {
  it("reads the report's text, or none, with no ternary over an empty string", () => {
    const gemini = SITE_DRIVERS["gemini.google.com"];
    const s = snippetsFor(gemini, "__s_ab12cd34", TURN_FNS);
    expect(s.boot).not.toMatch(/\?\([^()]{0,60}\|\|""\):""/);
    const panel = page(gemini, "r", '<immersive-panel><structured-content-container>The report</structured-content-container></immersive-panel>');
    panel.run(s.boot!);
    expect(panel.run(s.reportSum)).toEqual({ seat: "report_sum", len: 10, fnv: expect.any(Number), n: 1 });
    const none = page(gemini, "r", "<p>no panel</p>");
    none.run(s.boot!);
    expect(none.run(s.reportSum)).toEqual({ seat: "report_sum", len: 0, fnv: expect.any(Number), n: 1 });
    for (const site of Object.values(SITE_DRIVERS)) expect(snippetsFor(site, "__s_ab12cd34", TURN_FNS).boot).not.toMatch(/\?\([^()]{0,60}\|\|""\):""/);
  });
});

describe("gemini's attached files as tiles (card f1, 17 November)", () => {
  it("counts each uploader-file-preview in the composer, beside pictures and remove controls", () => {
    const gemini = SITE_DRIVERS["gemini.google.com"];
    const body = `<form><div><div><uploader-file-preview><span>TXT</span></uploader-file-preview><uploader-file-preview><span>PDF</span></uploader-file-preview><div class="ql-editor" contenteditable="true" role="textbox" aria-label="Enter a prompt here"></div></div></div></form>`;
    const { run } = page(gemini, "", body);
    expect(run(snippetsFor(gemini).files)).toMatchObject({ seat: "files", box: true, pics: 0, rm: 0, tiles: 2 });
  });
});

describe("claude.ai's box in an incognito chat (turn 125, 17 November)", () => {
  it("is found by its test id, whatever its label says there", () => {
    const claude = SITE_DRIVERS["claude.ai"];
    // As read at 16:34Z: a hidden static textarea, and the editor labelled for the incognito chat.
    const body = `<textarea aria-label="Write your prompt to Claude" data-testid="static-composer-input"></textarea><div contenteditable="true" role="textbox" data-testid="chat-input" aria-label="Incognito chat. Write your prompt to Claude"></div><button aria-label="Send message"></button>`;
    const { run } = page(claude, "", body);
    expect(run(snippetsFor(claude).found)).toMatchObject({ seat: "found", box: true });
    expect(run(snippetsFor(claude).focus)).toEqual({ seat: "focus", ok: true });
  });
});

describe("the which-browser question's page code (card k6, plan 4b6abe1)", () => {
  it("finds the card by its shape, as read on turn 110's chat: list-item buttons carrying device ids in a group", async () => {
    const { askCode } = await import("../src/seats/turn.ts");
    const rule = SITE_DRIVERS["claude.ai"].browserQuestion!;
    const id = (n: number) => `0b5e0000-0000-4000-8000-00000000b00${n}`;
    // Read 17 November, 17:12Z: bdi < span < span < button < div[listitem] < div[list] < div[group], in main; words of its own.
    const card = `<main><div role="group"><p>Which browser should I use to open example.com?</p><div role="list">${[1, 2, 3].map((n) => `<div role="listitem"><button><span><span><bdi>Browser ${n} macOS ${id(n)}</bdi></span></span></button></div>`).join("")}</div><button>Skip</button></div></main>`;
    const { run } = page(SITE_DRIVERS["claude.ai"], "", card);
    expect(run(askCode(rule))).toEqual({ seat: "ask", question: true, rows: [1, 2, 3].map((n) => `Browser ${n} macOS ${id(n)}`) });
  });

  it("finds the question in main and the option rows near it; none where it is not asked", async () => {
    const { askCode } = await import("../src/seats/turn.ts");
    const rule = SITE_DRIVERS["claude.ai"].browserQuestion!;
    const card = `<main><div><div><p>Multiple Chrome browsers are connected. Which one should I use?</p><div role="radiogroup"><div role="radio">Browser 1 aaaa</div><div role="radio">Browser 3 bbbb</div><button>Something else</button></div></div></div></main>`;
    const { run } = page(SITE_DRIVERS["claude.ai"], "", card);
    expect(run(askCode(rule))).toEqual({ seat: "ask", question: true, rows: ["Browser 1 aaaa", "Browser 3 bbbb", "Something else"] });
    expect(page(SITE_DRIVERS["claude.ai"], "", "<main><p>The heading is Example Domain.</p></main>").run(askCode(rule))).toEqual({ seat: "ask", question: false, rows: [] });
  });
});

describe("the memory-saved mark's page code (card o2 item 4, plan a3f1a74)", () => {
  const chatgpt = SITE_DRIVERS["chatgpt.com"];
  const turn = (reply: string, around: string) => `<main><article><div data-message-author-role="user">earlier</div><div ${"data-markdown-text-style"}="assistant-message">an earlier reply</div></article><article><div><span>${around}</span><div data-markdown-text-style="assistant-message">${reply}</div></div></article></main>`;

  it("counts the site's mark in the last reply's turn, outside its text, and names the first other short memory word", () => {
    const { run } = page(chatgpt, "", turn("the reply, which says Memory updated", "Memory updated"));
    expect(run(snippetsFor(chatgpt).memoryCode)).toEqual({ seat: "memory", n: 1, unknown: null });
    const other = page(chatgpt, "", turn("a reply", "Saved to your notes"));
    expect(other.run(snippetsFor(chatgpt).memoryCode)).toEqual({ seat: "memory", n: 0, unknown: "Saved to your notes" });
  });

  it("does not count the mark inside the reply's own text, nor in another reply's turn", () => {
    const inside = page(chatgpt, "", `<main><article><div data-markdown-text-style="assistant-message"><span>Memory updated</span></div></article></main>`);
    expect(inside.run(snippetsFor(chatgpt).memoryCode)).toEqual({ seat: "memory", n: 0, unknown: null });
    const earlier = page(chatgpt, "", `<main><article><span>Memory updated</span><div data-markdown-text-style="assistant-message">one</div></article><article><div data-markdown-text-style="assistant-message">two</div></article></main>`);
    expect(earlier.run(snippetsFor(chatgpt).memoryCode)).toEqual({ seat: "memory", n: 0, unknown: null });
  });

  it("finds no mark where the site's is not known, and none without a reply", () => {
    const gemini = SITE_DRIVERS["gemini.google.com"];
    expect(gemini.memorySaved).toBeNull();
    const { run } = page(gemini, "", `<main><div><span>Memory updated</span><model-response>a reply</model-response></div></main>`);
    expect(run(snippetsFor(gemini).memoryCode)).toEqual({ seat: "memory", n: 0, unknown: "Memory updated" });
    expect(page(chatgpt, "", "<main></main>").run(snippetsFor(chatgpt).memoryCode)).toEqual({ seat: "memory", n: 0, unknown: null });
  });
});

describe("each site's snippets on a page with its elements", () => {
  for (const site of Object.values(SITE_DRIVERS)) {
    it(`${site.site}: finds the box, the send control, the model button and the temporary chat's sign`, () => {
      const { run } = page(site);
      const s = snippetsFor(site);
      expect(run(s.check)).toEqual({ seat: "check", box: true, send: true, modelButton: true, temporaryOn: true });
      expect(run(s.found)).toMatchObject({ seat: "found", box: true, temporary: true, replies: 1 });
      expect((run(s.found) as { model: string }).model.length).toBeGreaterThan(0);
    });

    it(`${site.site}: focuses the box, and reads its text back by canonical length and FNV-1a`, () => {
      const { dom, run } = page(site);
      const s = snippetsFor(site);
      expect(run(s.focus)).toEqual({ seat: "focus", ok: true });
      const gone = page(site, "x", "<p>no box</p>");
      expect(gone.run(s.focus)).toEqual({ seat: "focus", ok: false });
      expect(gone.run(s.box)).toMatchObject({ seat: "box", found: false, len: 0, act: 0 });
      const text = "Instructions:\nBe brief.\n\nSay SEAT-OK and nothing else.";
      (dom.window.document.querySelector(site.box) as HTMLElement).textContent = text.replace(/\n/g, "\n\n");
      expect(run(s.box)).toEqual({ seat: "box", found: true, len: gateLength(text), fnv: fnv1a(gateForm(text)), clen: canon(text).length, cfnv: fnv1a(canon(text)), head: canon(text).slice(0, 80), rawDiffers: true, act: 1 });
    });

    it(`${site.site}: checks a chat-kind mode by its own snippet, its id in the result`, () => {
      const { run } = page(site);
      const s = snippetsFor(site);
      for (const mode of site.chatModes) expect(run(s.checkIn(mode.id))).toEqual({ seat: "check", mode: mode.id, box: true, send: true, modelButton: true, temporaryOn: true });
      expect(() => s.checkIn('chat"};alert(1);//')).toThrow(/a mode id/);
    });

    it(`${site.site}: canonicalises a no-break space in the box as the runner does, without a \\u escape in its code`, () => {
      const { dom, run } = page(site);
      const s = snippetsFor(site);
      const text = "Say\u00a0SEAT-OK and\u00a0nothing else.";
      (dom.window.document.querySelector(site.box) as HTMLElement).textContent = text;
      expect(run(s.box)).toMatchObject({ seat: "box", len: gateLength(text), fnv: fnv1a(gateForm(text)), rawDiffers: true });
    });

    it(`${site.site}: every snippet is plain characters a model can copy: no \\u escape, nothing beyond ASCII (the first live turns)`, () => {
      const s = snippetsFor(site);
      for (const [name, code] of Object.entries({ check: s.check, found: s.found, focus: s.focus, box: s.box, done: s.done, replySum: s.replySum, reply: s.reply(900), ...(s.picked ? { picked: s.picked } : {}) })) {
        expect(/\\u[0-9a-fA-F]{4}/.test(code), `${name} holds a \\u escape`).toBe(false);
        expect([...code].every((c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) <= 126), `${name} holds a character beyond ASCII`).toBe(true);
      }
    });

    it(`${site.site}: reads a long reply in slices that join to its length and checksum`, () => {
      // Card au-c: no trailing space, which a page never renders at a line's end.
      const reply = "SEAT-OK 1a2b3c " + "word ".repeat(500).trimEnd();
      const { run } = page(site, reply);
      const s = snippetsFor(site);
      const sum = run(s.replySum) as { len: number; fnv: number };
      expect(sum).toEqual({ seat: "reply_sum", len: reply.length, fnv: fnv1a(reply), n: 3 });
      const slices = replySlices(sum).map((k) => run(s.reply(k)) as { offset: number; len: number; part: string });
      expect(slices.every((slice) => slice.part.length <= SLICE)).toBe(true);
      expect(joinReply(slices, sum)).toEqual({ ok: true, text: reply });
      expect(run(s.done)).toMatchObject({ seat: "done", stop: false, send: true, replies: 1 });
    });

    it(`${site.site}: says what it does not find, on a page without the elements`, () => {
      const { run } = page(site, "", "<p>signed out</p>");
      const s = snippetsFor(site);
      expect(run(s.check)).toMatchObject({ seat: "check", box: false, send: false, modelButton: false });
      expect(run(s.focus)).toEqual({ seat: "focus", ok: false });
      expect(run(s.replySum)).toEqual({ seat: "reply_sum", len: 0, fnv: 2166136261, n: 1 });
    });
  }

  it("claude.ai: says while the reply is still being written", () => {
    const site = SITE_DRIVERS["claude.ai"];
    const { dom, run } = page(site, "half a rep");
    dom.window.document.querySelector("[data-is-streaming]")!.setAttribute("data-is-streaming", "true");
    expect(run(snippetsFor(site).done)).toMatchObject({ streaming: true });
  });

  it("gives every site a distinct, fixed code string for each snippet, and refuses a reply offset that is not a whole number", () => {
    for (const site of Object.values(SITE_DRIVERS)) {
      const a = snippetsFor(site);
      const b = snippetsFor(site);
      const codes = [a.found, a.check, a.focus, a.box, a.done, a.replySum, a.reply(0), a.reply(900)];
      expect(new Set(codes).size).toBe(codes.length);
      expect([b.found, b.check, b.focus, b.box, b.done, b.replySum, b.reply(0), b.reply(900)]).toEqual(codes);
      expect(() => a.reply(1.5)).toThrow();
    }
    expect(snippetsFor(SITE_DRIVERS["chatgpt.com"]).box).not.toBe(snippetsFor(SITE_DRIVERS["claude.ai"]).box);
  });
});

describe("the open picker, where the button does not show the model (card x6-fix3)", () => {
  it("chatgpt.com: reads the checked model, the menu's items and the effort slider's stop, as measured in x6p", () => {
    const site = SITE_DRIVERS["chatgpt.com"];
    const menu = `<div role="menu"><div role="menuitem">High<svg></svg></div><span role="slider" aria-valuenow="2" aria-valuemin="0" aria-valuemax="2"></span><div role="menuitem">Power</div><div role="menuitemradio" aria-checked="true">GPT-6<svg></svg></div><div role="menuitemradio" aria-checked="false">GPT-5.6 Sol</div></div>`;
    const { run } = page(site, "a reply", PAGES["chatgpt.com"]!.body("a reply") + menu);
    expect(run(snippetsFor(site).picked!)).toEqual({ seat: "picked", checked: ["GPT-6"], items: ["High", "Power"], slider: { now: 2, max: 2 }, line: null });
  });

  it("is given only to a site whose button needs it", () => {
    // Card w3: gemini's button shows no effort, so its picker confirms one.
    expect(snippetsFor(SITE_DRIVERS["gemini.google.com"]).picked).not.toBeNull();
    expect(snippetsFor(SITE_DRIVERS["claude.ai"]).picked).toBeNull();
  });
});

describe("the page's code under a name: one bootstrap a page load, short calls after it (card b1)", () => {
  for (const site of Object.values(SITE_DRIVERS)) {
    it(`${site.site}: answers missing before the bootstrap, then as the inline code does; a second bootstrap does nothing`, () => {
      const { dom, run } = page(site, "SEAT-OK " + "word ".repeat(300));
      const named = snippetsFor(site, "__s_ab12cd34");
      const inline = snippetsFor(site);
      expect(run(named.found)).toEqual({ seat: "missing" });
      expect(run(named.boot!)).toEqual({ seat: "boot", again: false });
      expect(run(named.boot!)).toEqual({ seat: "boot", again: true });
      for (const key of ["found", "check", "focus", "box", "done", "replySum"] as const) expect(run(named[key])).toEqual(run(inline[key]));
      expect(run(named.reply(900))).toEqual(run(inline.reply(900)));
      for (const mode of site.chatModes) expect(run(named.checkIn(mode.id))).toEqual(run(inline.checkIn(mode.id)));
      if (named.picked) expect(run(named.picked)).toEqual(run(inline.picked!));
      // The page cannot replace the functions: the property is frozen, not writable, not configurable.
      const w = dom.window as unknown as Record<string, unknown>;
      expect(() => dom.window.eval('window.__s_ab12cd34 = {found: () => "x"}; "set"')).not.toThrow();
      expect(Object.isFrozen(w["__s_ab12cd34"])).toBe(true);
      expect(Object.getOwnPropertyDescriptor(dom.window, "__s_ab12cd34")).toMatchObject({ writable: false, configurable: false });
      expect(run(named.found)).toEqual(run(inline.found));
    });

    it(`${site.site}: every call is short, the bootstrap is plain ASCII, and a name is __s_ and letters or digits`, () => {
      const named = snippetsFor(site, "__s_ab12cd34");
      for (const code of [named.found, named.check, named.focus, named.box, named.done, named.replySum, named.reply(45_000), ...site.chatModes.map((m) => named.checkIn(m.id))]) expect(code.length).toBeLessThan(90);
      expect([...named.boot!].every((c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) <= 126)).toBe(true);
      expect(/\\u[0-9a-fA-F]{4}/.test(named.boot!)).toBe(false);
      expect(() => snippetsFor(site, "x; alert(1)")).toThrow(/a page code's name/);
    });
  }
});

describe("each bootstrap defines only what its caller may run (card F1, plan c952d55)", () => {
  // Two chatgpt.com readings failed on 11 November: the bootstrap carried `picked`, the reading may not run it, and the
  // model called it once the picker was open.
  const NAME = "__s_f1f1f1f1";
  const defined = (site: SiteDriver, boot: string) => {
    const { dom, run } = page(site, "SEAT-OK");
    expect(run(boot)).toEqual({ seat: "boot", again: false });
    return Object.keys((dom.window as unknown as Record<string, object>)[NAME]!).sort();
  };
  for (const site of Object.values(SITE_DRIVERS)) {
    it(`${site.site}: the reading's bootstrap defines the checks and the menu reader alone, each one a call the reading may run`, () => {
      const r = readingSnippets(site.site, NAME);
      const allowed = new Set(r.named.map(([, code]) => code));
      const keys = defined(site, r.boot);
      // Card G1: a site with a product switch defines our product code too, and allows it.
      expect(keys).toEqual(site.product ? ["check", "checkIn", "labels", "menu", "pick", "product", "stop", "tools"] : ["check", "checkIn", "labels", "menu", "pick", "stop", "tools"]);
      if (site.product) expect(allowed.has(snippetsFor(site, NAME, READING_FNS).product!)).toBe(true);
      const s = snippetsFor(site, NAME, READING_FNS);
      expect(allowed.has(s.check)).toBe(true);
      expect(allowed.has(s.menu)).toBe(true);
      expect(allowed.has(s.labels)).toBe(true);
      // Card w3: each mode's pick code, as found and at the end.
      for (const mode of readModes(site.site)) expect(allowed.has(s.pick(mode.id))).toBe(true);
      for (const mode of readModes(site.site)) expect(allowed.has(s.checkIn(mode.id))).toBe(true);
      expect(r.boot).not.toContain("picked");
    });

    it(`${site.site}: the turn's bootstrap defines no check, and every function it defines has a call the turn may run`, () => {
      const s = snippetsFor(site, NAME, TURN_FNS);
      const keys = defined(site, s.boot!);
      // The menu reader too, for the tools read before the input (card x7).
      // The menu reader runs standalone in the turn (card x7), outside its bootstrap.
      // Start-and-check: a site whose long run's report can be read also defines its run and report readers (gemini).
      expect(keys).toEqual(["box", "card", "done", "focus", "found", "hard", ...(site.long ? ["long"] : []), ...(site.picker ? ["picked"] : []), "reply", "replySum", ...(site.long ? ["report", "reportSum"] : []), "shape", "struct"]);
      expect(s.boot!).not.toContain('seat:"menu"');
      const allowed = turnAllowed(s);
      expect(allowed.has(s.menuCode)).toBe(true);
      const callOf: Record<string, string | null> = { found: s.found, focus: s.focus, box: s.box, done: s.done, replySum: s.replySum, picked: s.picked, card: s.card, shape: s.shape };
      // The reply's slices are allowed as the runner names their offsets; a long run's readers as a long turn or check
      // names them (its input's length, the report's offsets).
      // Card SE2b: `hard` has no call of its own; the links read asks it on the page.
      expect(s.linksCode).toContain(".hard(");
      for (const key of keys) if (!["hard", "reply", "long", "report", "reportSum", "struct"].includes(key)) expect(allowed.has(callOf[key]!)).toBe(true);
      expect(s.boot!.length).toBeLessThan(snippetsFor(site, NAME).boot!.length);
    });
  }
});

describe("the model button's visible text (card d1, plan fc45175)", () => {
  it("leaves out a hidden select's options and aria-hidden text where the page is laid out", () => {
    const site = SITE_DRIVERS["chatgpt.com"];
    const { dom, run } = page(site, "a reply", `<div contenteditable="true"></div><button aria-label="Select ChatGPT model"><span>GPT-6 Astra</span><select><option>None</option><option>Minimal</option></select><span aria-hidden="true">icon</span></button>`);
    // jsdom lays nothing out; give every element a box, as a page does.
    Object.defineProperty(dom.window.HTMLElement.prototype, "getBoundingClientRect", { value: () => ({ width: 10, height: 10 }), configurable: true });
    expect(run(snippetsFor(site).found)).toMatchObject({ model: "GPT-6 Astra" });
  });
});

// Card G1 (15 December 2026): gemini's model button was "Open mode picker, currently Flash" and became "Selected model: Hydrogen" with the text
// "Hydrogen" (worker one's read-only look, 13:09Z); phase 1 read every page blank. Both pages read; a third wording is blank and `check` says so.
describe("gemini's model button, by either label (card G1)", () => {
  const site = SITE_DRIVERS["gemini.google.com"];
  const NEW = `<div class="ql-editor" contenteditable="true"></div><button aria-label="Open input menu to select tools and upload types"></button><button aria-label="Selected model: Hydrogen"><span>Hydrogen</span><span class="chevron"></span></button><button aria-label="Dictate"></button><button aria-label="Send message">Send</button><p>Just stopping by?</p>`;
  it("reads the new button's text, with its box, send and temporary chat", () => {
    const { run } = page(site, "a reply", NEW);
    expect(run(snippetsFor(site).found)).toMatchObject({ seat: "found", box: true, send: true, model: "Hydrogen", temporary: true });
    expect(run(snippetsFor(site).check)).toMatchObject({ seat: "check", box: true, modelButton: true });
  });
  it("still reads the old button, and prefers neither where both stand: the first shown in the page's order", () => {
    expect((page(site).run(snippetsFor(site).found) as { model: string }).model).toBe("Flash");
    const both = `${NEW}<button aria-label="Open mode picker, currently Flash">Flash</button>`;
    expect((page(site, "a reply", both).run(snippetsFor(site).found) as { model: string }).model).toBe("Hydrogen");
  });
  it("is blank, and the check says no model button, where the button's label is neither", () => {
    const { run } = page(site, "a reply", `<div class="ql-editor" contenteditable="true"></div><button aria-label="Pick a brain">Hydrogen</button><button aria-label="Send message">Send</button>`);
    expect(run(snippetsFor(site).found)).toMatchObject({ seat: "found", box: true, model: null });
    expect(run(snippetsFor(site).check)).toMatchObject({ box: true, modelButton: false });
  });
});

describe("a tool's pill in the box (card t1-fix: chatgpt.com's Web search, 12 November)", () => {
  const site = SITE_DRIVERS["chatgpt.com"];
  const BOX = `<form><div contenteditable="true"><p><span data-inline-selection-pill="" data-system-hint-type="search" data-system-hint-label="Web search"><span contenteditable="false"></span><span>Web search</span></span>Say hello.</p></div><button aria-label="Send"></button></form>`;
  it("leaves the pill's words out of the box's read-back, so the gate compares the input alone", () => {
    const { run } = page(site, "a reply", BOX);
    expect(run(snippetsFor(site).box)).toMatchObject({ seat: "box", len: gateLength("Say hello."), fnv: fnv1a(gateForm("Say hello.")) });
  });
  it("lists the pill among the controls, by its hint type and label", () => {
    const { run } = page(site, "a reply", BOX);
    const items = (run(snippetsFor(site).chipsCode) as { items: string[][] }).items;
    expect(items[0]).toEqual(["search", "Web search", "pill"]);
  });
});

describe("the reply read as replySum last read it (card F5)", () => {
  // claude.ai's 40,000-character reply (12 November): the element's text changed after the reply ended, and slices read
  // a minute later no longer matched the sum.
  // Card SE2 (turns 396 to 398, 18 December: 14 of every 15 slices of a 13,000-character reply came back cut near 1,000 characters, all three times). A slice of 900
  // characters is a longer answer once its quotes and line breaks are escaped (the tool counts the answer escaped once, card SE2b). The page cuts the reply by its answers' length.
  for (const site of Object.values(SITE_DRIVERS)) {
    it(`${site.site}: cuts a reply full of quotes and line breaks into slices whose answers all stay under 1,000 characters, and joins it whole`, () => {
      // Structured text as the bloomwinnow reply is: every line a quoted pair, nine in ten characters plain.
      const heavy = Array.from({ length: 330 }, (_, i) => `{"id": ${i}, "title": "Item \"${i}\"", "note": "line\none"}`).join("\n");
      const reply = "SEAT-OK " + heavy;
      const { run } = page(site, reply);
      const named = snippetsFor(site, "__s_ab12cd34", TURN_FNS);
      run(named.boot!);
      const sum = run(named.replySum) as { len: number; fnv: number; n: number };
      expect(sum.len).toBe(reply.length);
      expect(sum.n).toBeGreaterThan(Math.ceil(reply.length / SLICE));
      const answers = replySlices(sum).map((k) => run(named.reply(k)) as { offset: number; len: number; part: string });
      // The answer as the page returns it, which is what the browser tool counts: never past 1,000 characters.
      for (const answer of answers) {
        const text = JSON.stringify(answer);
        expect(text.length, `slice at ${answer.offset}`).toBeLessThanOrEqual(1_000);
      }
      // Whole by the sum's own length and checksum (the page's text as the page reads it, which is what the sum counts).
      const joined = joinReply(answers, sum);
      expect(joined).toMatchObject({ ok: true });
      expect(joined.ok && joined.text.length).toBe(sum.len);
      expect(joined.ok && joined.text.includes('Item "7"')).toBe(true);
      // The code of today's kind, 900 characters from an offset, is what this replaced: its answers for the same reply pass 1,000.
      const old = Array.from({ length: Math.ceil(reply.length / SLICE) }, (_, k) => JSON.stringify({ seat: "reply", offset: k * SLICE, len: reply.length, part: reply.slice(k * SLICE, (k + 1) * SLICE) }).length);
      expect(old.filter((n) => n > 1_000).length).toBeGreaterThan(old.length / 2);
    });
  }
  it("never cuts between the two halves of a surrogate pair, and counts a control character and a backslash as heavy", () => {
    const site = SITE_DRIVERS["gemini.google.com"];
    // Every other character an emoji (a pair), at a length where a plain cut would fall inside one; then backslashes and tabs.
    const reply = "😀x".repeat(700) + "\\\t".repeat(300) + "end";
    const { run } = page(site, reply);
    const named = snippetsFor(site, "__s_ab12cd34", TURN_FNS);
    run(named.boot!);
    const sum = run(named.replySum) as { len: number; fnv: number; n: number };
    const answers = replySlices(sum).map((k) => run(named.reply(k)) as { offset: number; len: number; part: string });
    for (const answer of answers) {
      const first = answer.part.charCodeAt(0);
      const last = answer.part.charCodeAt(answer.part.length - 1);
      expect(first >= 0xdc00 && first <= 0xdfff, `slice at ${answer.offset} starts inside a pair`).toBe(false);
      expect(last >= 0xd800 && last <= 0xdbff, `slice at ${answer.offset} ends inside a pair`).toBe(false);
      expect(JSON.stringify(answer).length).toBeLessThanOrEqual(1_000);
    }
    expect(joinReply(answers, sum)).toMatchObject({ ok: true });
  });
  it("joins slices that each start where the one before ended, and refuses a gap, a repeated or an empty slice", () => {
    const text = "abcdefghij";
    const sum = { len: text.length, fnv: fnv1a(text) };
    const at = (offset: number, part: string) => ({ offset, len: text.length, part });
    expect(joinReply([at(0, "abc"), at(3, "defg"), at(7, "hij")], sum)).toEqual({ ok: true, text });
    expect(joinReply([at(0, "abc"), at(7, "hij")], sum)).toMatchObject({ ok: false, kind: "missing", why: "no slice at 3" });
    expect(joinReply([at(0, "abc"), at(3, ""), at(7, "hij")], sum)).toMatchObject({ ok: false, kind: "missing" });
    expect(joinReply([at(0, "abc"), at(3, "defg"), at(7, "hix")], sum)).toMatchObject({ ok: false, kind: "checksum" });
    expect(replySlices({ len: 0 })).toEqual([]);
    expect(replySlices({ len: 2_000 })).toEqual([0, 1, 2]);
    expect(replySlices({ len: 2_000, n: 5 })).toEqual([0, 1, 2, 3, 4]);
    // Card SE2b: no slice of a text that is there says it is held back; an empty reply is not.
    expect(replySlices({ len: 2_000, n: 0 })).toEqual([]);
    expect([heldBack({ len: 2_000, n: 0 }), heldBack({ len: 2_000 }), heldBack({ len: 0, n: 0 }), heldBack(null)]).toEqual([true, false, false, false]);
  });

  for (const site of Object.values(SITE_DRIVERS)) {
    it(`${site.site}: slices the snapshot the sum took, whatever the element holds after it`, () => {
      const { dom, run } = page(site, "SEAT-OK " + "word ".repeat(300));
      const named = snippetsFor(site, "__s_ab12cd34", TURN_FNS);
      expect(run(named.boot!)).toEqual({ seat: "boot", again: false });
      const sum = run(named.replySum) as { len: number; fnv: number };
      const els = dom.window.document.querySelectorAll(site.reply);
      els[els.length - 1]!.textContent += " 1 minute ago";
      const first = run(named.reply(0)) as { len: number; part: string };
      expect(first.len).toBe(sum.len);
      expect(first.part).toBe(("SEAT-OK " + "word ".repeat(300)).slice(0, SLICE));
      // The next sum takes a new snapshot.
      expect((run(named.replySum) as { len: number }).len).toBe(sum.len + " 1 minute ago".length);
      expect((run(named.reply(0)) as { len: number }).len).toBe(sum.len + " 1 minute ago".length);
    });
  }
});

describe("the gate's one form (card p1): what each site's box changes on a paste, measured 12 November", () => {
  // Box tests that sent nothing: gemini drops "- ", "* " and "1. " at an unindented line's start (list formatting);
  // claude.ai drops "~~" (strikethrough); chatgpt.com puts a line break before a link's address.
  const input = "Intro \u{1F60A} \u00d7 cafe\u0301\n- bullet\n  - nested\n1. one\n2. two\n~~old~~ new\n[link](https://example.com) end";
  const boxes: Record<string, string> = {
    "gemini.google.com": "Intro \u{1F60A} \u00d7 caf\u00e9\nbullet\n  - nested\none\n2. two\n~~old~~ new\n[link](https://example.com) end",
    "claude.ai": "Intro \u{1F60A} \u00d7 cafe\u0301\n- bullet\n  - nested\n1. one\n2. two\nold new\n[link](https://example.com) end",
    "chatgpt.com": "Intro \u{1F60A} \u00d7 cafe\u0301\n- bullet\n  - nested\n1. one\n2. two\n~~old~~ new\n[link](\nhttps://example.com) end",
  };
  for (const site of Object.values(SITE_DRIVERS)) {
    it(`${site.site}: the box as the site changes it passes the gate, counted in code points on both sides`, () => {
      const { dom, run } = page(site, "x");
      const box = dom.window.document.querySelector(site.box)!;
      box.textContent = boxes[site.site]!;
      expect(run(snippetsFor(site).box)).toMatchObject({ seat: "box", len: gateLength(input), fnv: fnv1a(gateForm(input)) });
    });
  }

  it("passes bloomwinnow's grade of 19:34Z on gemini: a fenced block and a four-item numbered list, the numbers dropped (card m1)", () => {
    const gemini = SITE_DRIVERS["gemini.google.com"];
    // Measured 20:12Z: gemini's box keeps the fences and drops every list number ("1." and "2." both).
    const input = "Grade these answers.\n\n```json\n{\"rank\": [1, 2]}\n```\n\n1. First\n2. Second\n3. Third\n4. Fourth\nEnd.";
    const shown = "Grade these answers.\n\n```json\n{\"rank\": [1, 2]}\n```\n\nFirst\nSecond\nThird\nFourth\nEnd.";
    const { dom, run } = page(gemini, "x");
    dom.window.document.querySelector(gemini.box)!.textContent = shown;
    const read = run(snippetsFor(gemini).box) as { len: number; fnv: number; clen: number };
    expect(read).toMatchObject({ seat: "box", len: gateLength(input), fnv: fnv1a(gateForm(input)) });
    // Its canonical form differs from the input's, so the answer says reformatted.
    expect(read.clen).not.toBe(canon(input).length);
  });

  // Card m2 (bloomwinnow's turn 180, 23:51Z, 17 November): numbered items in bold, each with an indented bullet and a
  // markdown link; gemini's box made lists of both and dropped the markers, as measured at 00:11Z, 18 November.
  it("passes bloomwinnow's list shape through gemini's box, where the old form lost a character a bullet line", () => {
    const input = "Grade these two notes.\n\n1. **Version 3.45.3** (released in May)\n   * Source: [the first notes](https://example.com/a)\n2. **Version 3.54.1** (released in October)\n   * Source: [the second notes](https://example.com/b)\n\nEnd.";
    const shown = "Grade these two notes.\n\n\n\n\n**Version 3.45.3** (released in May)\nSource: [the first notes](https://example.com/a)\n**Version 3.54.1** (released in October)\nSource: [the second notes](https://example.com/b)\n\n\n\n\nEnd.";
    expect(gateForm(shown)).toBe(gateForm(input));
    expect(gateLength(input)).toBe(182);
    const gemini = SITE_DRIVERS["gemini.google.com"];
    const { dom, run } = page(gemini, "x");
    dom.window.document.querySelector(gemini.box)!.textContent = shown;
    expect(run(snippetsFor(gemini).box)).toMatchObject({ seat: "box", len: gateLength(input), fnv: fnv1a(gateForm(input)) });
  });

  it("drops one list marker at a line's start after any indent, on both sides; never a look-alike inside a line", () => {
    // Card m1, widened by card m2 (00:11Z, 18 November): gemini's box drops ordered numbers and an indented bullet's
    // marker with its indent; one rule for every list start, on our input and the box alike.
    expect(gateForm("a\n  - x\n2. y\n1) z\n+ w\n   * v")).toBe("axyzwv");
    // A marker's look-alike inside a line stays; so does a line that only begins like a number.
    expect(gateForm("2 * 3\na - b\n2*3")).toBe("2*3a-b2*3");
    // A marker alone on its line goes (an empty list item in the box).
    expect(gateForm("a\n-\n  *\nb")).toBe("ab");
    expect(gateLength("\u{1F60A}")).toBe(1);
    expect(gateForm("cafe\u0301")).toBe("caf\u00e9");
    expect(gateForm("a b\nc")).not.toBe(gateForm("a b\nd"));
  });
});

describe("the reply's text without its citation chips (card r3)", () => {
  // A searched reply's chips sit inline after the sentence they back ("… in 2026. reuters.com"); a site's selector names them.
  const chatgpt: SiteDriver = { ...SITE_DRIVERS["chatgpt.com"], citations: "span.cite" };
  const replyHtml = 'Rates rose in 2026. <span class="cite"><a href="#">reuters.com</a></span> See reuters.com for more. <span class="cite">apnews.com +2</span>';
  const read = (site: SiteDriver) => {
    const { dom, run } = page(site, "x");
    const els = dom.window.document.querySelectorAll(site.reply);
    els[els.length - 1]!.innerHTML = replyHtml;
    const named = snippetsFor(site, "__s_ab12cd34", TURN_FNS);
    run(named.boot!);
    const sum = run(named.replySum) as { len: number; fnv: number };
    const part = (run(named.reply(0)) as { part: string }).part;
    return { sum, part };
  };

  it("leaves each chip's label out where it stands, with the space before it, and a mention of the same words elsewhere", () => {
    const { sum, part } = read(chatgpt);
    expect(part).toBe("Rates rose in 2026. See reuters.com for more.");
    expect(sum).toMatchObject({ seat: "reply_sum", len: part.length, fnv: fnv1a(part) });
  });

  // Card au-a (finding 4): each chip's label is cut at the chip's own place, never at the prose's first match.
  it("cuts each chip's label at the chip's own place, not where the prose names the same source first", () => {
    const at = (html: string) => {
      const { dom, run } = page(chatgpt, "x");
      const els = dom.window.document.querySelectorAll(chatgpt.reply);
      els[els.length - 1]!.innerHTML = html;
      const named = snippetsFor(chatgpt, "__s_ab12cd34", TURN_FNS);
      run(named.boot!);
      const sum = run(named.replySum) as { len: number; fnv: number };
      return { sum, part: (run(named.reply(0)) as { part: string }).part };
    };
    const { sum, part } = at('Reuters reported that rates rose. <span class="cite">Reuters</span> Then Reuters said more. <span class="cite">Reuters</span>');
    expect(part).toBe("Reuters reported that rates rose. Then Reuters said more.");
    expect(sum).toMatchObject({ seat: "reply_sum", len: part.length, fnv: fnv1a(part) });
    // A chip whose label the prose repeats after it: the chip's own goes, the later mention stays.
    expect(at('Rates rose. <span class="cite">apnews.com</span> See apnews.com for more.').part).toBe("Rates rose. See apnews.com for more.");
  });

  it("reads the whole text where the site names no chips", () => {
    expect(read({ ...SITE_DRIVERS["chatgpt.com"], citations: null }).part).toBe("Rates rose in 2026. reuters.com See reuters.com for more. apnews.com +2");
    expect(SITE_DRIVERS["claude.ai"].citations).toBeNull();
  });

  // Measured 12 November (12:28Z, 12:29Z): each site's chip as its page holds it (spans here where the page has divs:
  // a parser closes a p at a div, which the page's own script never meets).
  // Card w2a: a reply's structure for a local probe: names and numbers, never a word of the page or an address.
  it("reads a reply's structure as tags and attribute names, with no text and no address, and counts what it withholds (card w2a)", () => {
    const site = SITE_DRIVERS["claude.ai"];
    const { dom, run } = page(site, "x");
    const els = dom.window.document.querySelectorAll(site.reply);
    els[els.length - 1]!.innerHTML = '<div class="status w-1/2 ok" data-state="open" aria-label="SECRETLABEL" aria-live="polite" role="status" href="https://h.example/p?q=1"><a href="https://x.example/q?a=1" data-dest="https://u.example/z" class="lnk" title="TITLEWORD">LINKTEXT</a><p>Some words of the answer</p></div>' + "<span>s</span>".repeat(12);
    const named = snippetsFor(site, "__s_ab12cd34", TURN_FNS);
    const code = named.struct(0);
    expect(code.length).toBeLessThan(400);
    run(named.boot!);
    // The tool cuts an answer near 1,000 characters: every slice is read whole, the tree a few of them.
    const first = run(code) as { seat: string; offset: number; len: number; part: string; nodes: number; withheld: number };
    const slices = [first];
    for (let k = 1, have = first.part.length; have < first.len; k++) {
      slices.push(run(named.struct(k)) as typeof first);
      have += slices.at(-1)!.part.length;
    }
    for (const slice of slices) expect(JSON.stringify(slice).length, `slice ${slice.offset}`).toBeLessThan(1000);
    const read = { tree: slices.map((p) => p.part).join(""), withheld: first.withheld, nodes: first.nodes };
    expect(read.tree.length).toBe(first.len);
    expect(read.tree).toContain("div .status.ok data-state=open aria-live=polite role=status c2");
    expect(read.tree).toContain("a .lnk c0 t8");
    expect(read.tree).toContain("p c0 t24");
    for (const leaked of ["SECRETLABEL", "TITLEWORD", "LINKTEXT", "Some words", "x.example", "h.example", "u.example", "w-1/2", "href", "title"]) expect(read.tree, leaked).not.toContain(leaked);
    // The address-bearing data-dest is counted, not returned; a long run of siblings is cut to its first and last three.
    expect(read.withheld).toBe(1);
    expect(read.tree).toMatch(/~7\b/);
    expect(read.nodes).toBeLessThan(40);
  });

  // Card w2a (contract 1.3.33-draft §5.2; probes of 1 December, turns 290 and 291): the page's own interface marks, never
  // words. Each fixture keeps the measured elements and attributes, with the page's words replaced by nonce words, and an
  // answer paragraph that reads like the clutter and must stay.
  describe("site clutter out of a reply's text, by the page's own marks (card w2a)", () => {
    const textOf = (site: SiteDriver, html: string, over: Partial<SiteDriver> = {}) => {
      const driver = { ...site, ...over };
      const { dom, run } = page(driver, "x");
      const els = dom.window.document.querySelectorAll(driver.reply);
      els[els.length - 1]!.innerHTML = html;
      const named = snippetsFor(driver, "__s_ab12cd34", TURN_FNS);
      run(named.boot!);
      const sum = run(named.replySum) as { len: number; n: number };
      const parts: string[] = [];
      for (const k of replySlices(sum)) parts.push((run(named.reply(k)) as { part: string }).part);
      return parts.join("");
    };
    const status = (words: string) => `<div data-cds="TurnStatus" data-state="done"><div role="group"><span><span><span>${words}</span></span></span><button type="button" aria-expanded="false"><span aria-hidden="true"><span data-cds="Icon" aria-hidden="true">\uf003</span></span></button></div><span class="sr-only" role="status" aria-live="polite">${words}</span></div>`;
    const ANSWER = '<div data-cds="Prose"><div data-alluvium="true"><p>NONCE-ALPHA is the first paragraph.</p>';
    const STAY = '<p>The page said Searched the web earlier, and this sentence is the answer\'s own.</p></div></div>';

    it("claude.ai: cuts the status block before and inside the reply, and keeps an answer that says its words", () => {
      const claude = SITE_DRIVERS["claude.ai"];
      const html = `<div>${status("Searched the web")}${ANSWER}${STAY}</div>`;
      expect(textOf(claude, html)).toBe("NONCE-ALPHA is the first paragraph.\n\nThe page said Searched the web earlier, and this sentence is the answer's own.");
      // Without the site's mark the block is the page's text, as before.
      expect(textOf(claude, html, { clutter: null })).toContain("Searched the web\n");
      const inside = `<div>${status("Searched the web")}<div data-cds="Prose"><div data-alluvium="true"><p>NONCE-ALPHA is the first paragraph.</p></div></div>${status("Fetched a page")}<div data-cds="Prose"><div data-alluvium="true"><p>NONCE-BETA is the second.</p></div></div></div>`;
      expect(textOf(claude, inside)).toBe("NONCE-ALPHA is the first paragraph.\n\nNONCE-BETA is the second.");
    });

    it("claude.ai: once the status rows are cut, the site's own copy agrees with the page and is taken", () => {
      const claude = SITE_DRIVERS["claude.ai"];
      const rows = ["Searched the web", "Fetched a source page", "Searched the web again", "Read another source page"].map(status).join("");
      const html = `<div>${rows}${ANSWER}<p>NONCE-GAMMA second paragraph of the answer.</p></div></div></div>`;
      const copy = "NONCE-ALPHA is the first paragraph.\n\nNONCE-GAMMA second paragraph of the answer.";
      const raw = stripWrapper(claude, textOf(claude, html, { clutter: null }));
      const cut = stripWrapper(claude, textOf(claude, html));
      expect(copyAgrees(copy, raw)).toBe(false);
      expect(copyAgrees(copy, cut)).toBe(true);
    });

    const chip = (label: string) => `<span data-markdown-copy="contents"><span class="ms-1" data-search-result-target=""><a data-testid="chatgpt-citation" type="button" aria-haspopup="dialog"><span><span><img><span>${label}</span></span></span></a></span></span>`;
    const group = (label: string, more: string) => `<span data-markdown-copy="contents"><span data-search-result-target=""><a data-testid="chatgpt-citation"><div>${label}</div><div>${more}</div></a></span></span>`;
    const table = `<div data-markdown-table="true" data-wide-block=""><div data-horizontal-scroll="true"><div><table><thead><tr><th data-col-size="sm"><span>Fact</span></th><th data-col-size="lg"><span>Value</span></th></tr></thead><tbody><tr><td><span>Weight</span></td><td><span>NONCE-ONE kg | about.</span>${chip("nonce-one.example")}</td></tr><tr><td><span>Habitat</span></td><td><span>NONCE-TWO islands.</span>${chip("nonce-two.example")}</td></tr></tbody></table></div></div><div data-block-actions="true" data-markdown-copy="exclude"><button type="button"><svg aria-hidden="true"><use></use></svg></button></div></div>`;

    it("chatgpt.com: a table comes as a Markdown pipe table, its cells without the chips, a pipe escaped", () => {
      const gpt = SITE_DRIVERS["chatgpt.com"];
      expect(textOf(gpt, `<div>${table}<p>NONCE-AFTER the table.</p></div>`)).toBe("| Fact | Value |\n| --- | --- |\n| Weight | NONCE-ONE kg \\| about. |\n| Habitat | NONCE-TWO islands. |\n\nNONCE-AFTER the table.");
      // Where the site names no tables, the page's own text stays.
      expect(textOf(gpt, `<div>${table}</div>`, { tables: false })).not.toContain("| --- |");
    });

    it("chatgpt.com: a bare source line with its count goes, and a prose line of the same words stays", () => {
      const gpt = SITE_DRIVERS["chatgpt.com"];
      const html = `<div><p>Read this: NONCE-PRE<br>openaccess.nonce.example<br>+2</p><div><span>NONCE-CLAIM, sourced.</span>${group("openaccess.nonce.example", "+2")}</div><p>NONCE-LAST paragraph.</p>${chip("nonce-one.example")}</div>`;
      expect(textOf(gpt, html)).toBe("Read this: NONCE-PRE\nopenaccess.nonce.example\n+2\n\nNONCE-CLAIM, sourced.\n\nNONCE-LAST paragraph.");
      // The older layout's [data-pill] is still a chip.
      expect(SITE_DRIVERS["chatgpt.com"].citations).toContain("[data-pill]");
    });

    it("leaves a page with none of the marks as it was, on every site", () => {
      for (const site of Object.values(SITE_DRIVERS)) expect(textOf(site, "<p>NONCE-PLAIN one.</p><p>NONCE-PLAIN two.</p>")).toBe("NONCE-PLAIN one.\n\nNONCE-PLAIN two.");
      // Card G4: gemini's reply holds its action bar, whose buttons are not the reply's words.
      expect(SITE_DRIVERS["gemini.google.com"].clutter).toBe('[role="toolbar"][aria-label="Response actions"]');
      expect(SITE_DRIVERS["gemini.google.com"].tables).toBe(false);
    });
  });

  it("reads a large reply's structure in slices, each whole under the tool's cut, the end of the reply kept (card w2a)", () => {
    const site = SITE_DRIVERS["gemini.google.com"];
    const { dom, run } = page(site, "x");
    const els = dom.window.document.querySelectorAll(site.reply);
    els[els.length - 1]!.innerHTML = Array.from({ length: 30 }, (_, i) => `<section class="block-${i} wide-element tall-element more-class-names another-one" data-index="${i}" data-testid="section-${i}"><div class="inner-wrapper-element with-more-names" data-kind="wrap"><p class="line-of-text-element and-names" data-row="${i}">${"w".repeat(i + 1)}</p></div></section>`).join("") + '<div class="suggestions" data-last="end"><button>x</button></div>';
    const named = snippetsFor(site, "__s_ab12cd34", TURN_FNS);
    run(named.boot!);
    const first = run(named.struct(0)) as { len: number; part: string };
    const slices = [first];
    for (let k = 1, have = first.part.length; have < first.len; k++) {
      slices.push(run(named.struct(k)) as typeof first);
      have += slices.at(-1)!.part.length;
    }
    expect(slices.length).toBeGreaterThan(1);
    for (const slice of slices) expect(JSON.stringify(slice).length).toBeLessThanOrEqual(1000);
    const tree = slices.map((p) => p.part).join("");
    expect(tree.length).toBe(first.len);
    // Thirty-one children are cut to the first three and the last three; the suggestions block at the end is kept.
    expect(tree).toContain("~25");
    expect(tree).toContain("div .suggestions data-last=end c1");
  });

  it("leaves out chatgpt.com's data-pill chip and gemini's source-inline-chip, as measured", () => {
    const at = (site: SiteDriver, html: string) => {
      const { dom, run } = page(site, "x");
      const els = dom.window.document.querySelectorAll(site.reply);
      els[els.length - 1]!.innerHTML = html;
      const named = snippetsFor(site, "__s_ab12cd34", TURN_FNS);
      run(named.boot!);
      run(named.replySum);
      return (run(named.reply(0)) as { part: string }).part;
    };
    // Card au-c: two paragraphs read with a blank line between them, as a page gives them; the former "…shape.NONCE-1"
    // came from the old innerText shim (textContent), not from the measure.
    expect(at(SITE_DRIVERS["chatgpt.com"], '<p><span>A circle is a round shape.</span> <span><span data-pill="" data-variant="x"><span><span>en.wikipedia.org</span></span></span></span></p><p><span>NONCE-1</span></p>')).toBe("A circle is a round shape.\n\nNONCE-1");
    expect(at(SITE_DRIVERS["gemini.google.com"], '<p><span class="citation-10 citation-end-10">A circle is a round shape.</span> <source-inline-chip><span><button aria-label="x"><span><span class="source-title">Wikipedia</span></span></button></span></source-inline-chip></p><p><span>NONCE-1</span></p>')).toBe("A circle is a round shape.\n\nNONCE-1");
  });
});

describe("a menu item whose first line holds no letter (card k3, 17:19Z)", () => {
  // claude.ai: each item's text began with an invisible line, which the label took ("" with the text in `more`), so its
  // "Manage connectors", its Memory and its Research went unseen and turn 101 was refused.
  it("takes the first line with a letter or digit as the label", async () => {
    const site = SITE_DRIVERS["claude.ai"];
    const menu = '<div role="menu"><div role="menuitem"><div>\u200b</div><div>Manage connectors</div></div><div role="menuitemcheckbox" aria-checked="true"><div>\u2060</div><div>Memory </div></div><div role="menuitemcheckbox" aria-checked="true"><span>Claude in Chrome</span></div><div role="menuitem"><div>\u200b</div><div>Upload or add files</div><div>\u2318 Command U</div></div></div>';
    const { runA } = page(site, "x", PAGES[site.site]!.body("x") + menu);
    expect(await runA(snippetsFor(site).menuCode)).toEqual({ seat: "menu", items: [["menuitem", null, "Manage connectors", ""], ["menuitemcheckbox", "true", "Memory", ""], ["menuitemcheckbox", "true", "Claude in Chrome", ""], ["menuitem", null, "Upload or add files", "\u2318 Command U"]], steady: true });
  });
});

describe("the open menu's entries (card F4)", () => {
  // The shapes the reading's model reached for on chatgpt.com: menu items with aria-checked, Radix data-state, a switch
  // inside an item; labels cut to 60 characters, at most 60 items.
  const MENU = `<div role="menu"><div role="menuitemradio" aria-checked="true">GPT-6</div><div role="menuitemradio" aria-checked="false">GPT-5.6 Sol</div><div role="menuitemcheckbox" data-state="unchecked">Web search</div><div role="menuitem">Connectors<span role="switch" aria-checked="true"></span></div><div role="menuitem">${"x".repeat(90)}</div><div role="menuitemradio" aria-checked="false"><div>Quick answers</div><div>3.5 Flash-Lite</div></div></div>`;
  for (const site of Object.values(SITE_DRIVERS)) {
    it(`${site.site}: gives each item's role, checked state and label, the same inline and under a name`, async () => {
      const { run, runA } = page(site, "a reply", MENU);
      const inline = snippetsFor(site);
      const out = await runA(inline.menu);
      // An item's first line is its label, the rest apart (card F6: gemini's two-line items read as one label).
      expect(out).toEqual({ seat: "menu", items: [["menuitemradio", "true", "GPT-6", ""], ["menuitemradio", "false", "GPT-5.6 Sol", ""], ["menuitemcheckbox", "unchecked", "Web search", ""], ["menuitem", "true", "Connectors", ""], ["menuitem", null, "x".repeat(60), ""], ["menuitemradio", "false", "Quick answers", "3.5 Flash-Lite"]], steady: true });
      const named = snippetsFor(site, "__s_ab12cd34", READING_FNS);
      expect(run(named.boot!)).toEqual({ seat: "boot", again: false });
      expect(await runA(named.menu)).toEqual(out);
      // Standalone, with no bootstrap (the turn's tools read, card x7).
      expect(await page(site, "a reply", MENU).runA(named.menuCode)).toEqual(out);
      expect(named.menu.length).toBeLessThan(96);
    });
  }
  it("answers no items with no menu open, and at most 60", async () => {
    const site = SITE_DRIVERS["chatgpt.com"];
    expect(await page(site).runA(snippetsFor(site).menu)).toEqual({ seat: "menu", items: [], steady: true });
    const many = `<div role="menu">${'<div role="menuitem">a</div>'.repeat(80)}</div>`;
    expect((await page(site, "r", many).runA(snippetsFor(site).menu) as { items: unknown[] }).items).toHaveLength(60);
  });

  // Card n2 (16:42Z to 16:50Z, 23 November): chatgpt.com keeps hidden menus mounted, checked radios and a checkbox in
  // them; its "+" menu is plain buttons in the element the "+" button's aria-controls names.
  it("reads no hidden item, and chatgpt.com's plain buttons by its driver's selector", async () => {
    const hidden = '<div role="menu" hidden><div role="menuitemradio" aria-checked="true">A choice</div><div role="menuitemcheckbox" aria-checked="true">A switch</div></div><div style="display: none"><div role="menu"><div role="menuitemradio" aria-checked="true">Another</div></div></div>';
    // As measured at 17:03Z; the sidebar's own expanded trigger and its buttons are not read (16:59Z).
    const item = (label: string) => `<button type="button" data-list-navigation-item="true">${label}</button>`;
    const plus = `<button aria-expanded="true" aria-controls="side">Menu</button><nav id="side"><a href="/c/1">A past chat</a><button>Not in the menu</button></nav><form><div><div contenteditable="true"></div></div><button aria-expanded="true" data-state="open">+</button></form><div><div data-composer-overlay-floating-ui="true"><div><div data-mention-list-scroll-area="">${item("Add photos &amp; files")}${item("Web search")}<div>${item("Documents")}</div></div></div></div></div><div data-composer-overlay-floating-ui="true" hidden>${item("Shut")}</div>`;
    const chatgpt = SITE_DRIVERS["chatgpt.com"];
    expect(await page(chatgpt, "r", hidden).runA(snippetsFor(chatgpt).menuCode)).toEqual({ seat: "menu", items: [], steady: true });
    expect(await page(chatgpt, "r", hidden + plus).runA(snippetsFor(chatgpt).menuCode)).toEqual({ seat: "menu", items: [["button", null, "Add photos & files", ""], ["button", null, "Web search", ""], ["button", null, "Documents", ""]], steady: true });
    // Under a name too, and only where the site's driver asks for it.
    const named = snippetsFor(chatgpt, "__s_ab12cd34", READING_FNS);
    const p = page(chatgpt, "r", hidden + plus);
    p.run(named.boot!);
    expect(((await p.runA(named.menu)) as { items: unknown[] }).items).toHaveLength(3);
    const claude = SITE_DRIVERS["claude.ai"];
    expect(await page(claude, "r", hidden + plus).runA(snippetsFor(claude).menuCode)).toEqual({ seat: "menu", items: [], steady: true });
  });

  it("reads the tab's host and whether the prompt box is there, for a sign-in the driver names (card n2)", () => {
    for (const site of Object.values(SITE_DRIVERS)) {
      const s = snippetsFor(site);
      expect(page(site).run(s.signCode)).toEqual({ seat: "sign", host: new URL(PAGES[site.site]!.url).host, box: true, ask: false, dlg: false, chk: false });
      expect(page(site, "r", "<p>Sign in</p>").run(s.signCode)).toMatchObject({ seat: "sign", box: false });
    }
  });

  // Card GS1: gemini signed out keeps its prompt box beside a "Sign in" button, so the box alone is no proof that the account is in.
  it("reads a sign-in control, a dialog and a check's frame beside the box, shown ones only, and says yes or no of each (card GS1)", () => {
    const gemini = SITE_DRIVERS["gemini.google.com"];
    const read = (beside: string) => page(gemini, "r", PAGES[gemini.site]!.body("r") + beside).run(snippetsFor(gemini).signCode);
    const clear = { seat: "sign", host: "gemini.google.com", box: true, ask: false, dlg: false, chk: false };
    expect(read('<a href="https://accounts.google.com/ServiceLogin">Sign in</a>')).toEqual({ ...clear, ask: true });
    expect(read('<button aria-label="Log in with Google"></button>')).toEqual({ ...clear, ask: true });
    // An icon's name in a line of its own before the words, and the two other ways in.
    expect(read("<button><div>account_circle</div><div>Sign in</div></button>")).toEqual({ ...clear, ask: true });
    expect(read("<button>Continue with Google</button>")).toEqual({ ...clear, ask: true });
    expect(read('<a href="/signup">Sign up</a>')).toEqual({ ...clear, ask: true });
    expect(read('<div role="dialog">Before you continue</div>')).toEqual({ ...clear, dlg: true });
    expect(read('<iframe title="reCAPTCHA"></iframe>')).toEqual({ ...clear, chk: true });
    // The account's own button, words in running text, and anything hidden.
    expect(read('<a href="https://accounts.google.com/SignOutOptions" aria-label="Google Account"></a><p>Sign in to see more</p><div hidden><button>Sign in</button><div role="dialog"></div></div>')).toEqual(clear);
  });

  // Card n1 (23 November): claude.ai's "+" menu fills after it opens (turn 192 read 8 items, turn 195 read 5).
  it("looks again until two looks find the same count, and says a menu still filling is not steady", async () => {
    const site = SITE_DRIVERS["claude.ai"];
    const filling = page(site, "r", `<div role="menu">${'<div role="menuitem">a</div>'.repeat(5)}</div>`);
    const w = filling.dom.window;
    w.setTimeout(() => w.document.querySelector('[role="menu"]')!.insertAdjacentHTML("beforeend", '<div role="menuitem">b</div>'.repeat(3)), 100);
    expect(await filling.runA(snippetsFor(site).menuCode)).toMatchObject({ seat: "menu", steady: true });
    expect(((await filling.runA(snippetsFor(site).menuCode)) as { items: unknown[] }).items).toHaveLength(8);
    const growing = page(site, "r", '<div role="menu"></div>');
    const g = growing.dom.window;
    const timer = g.setInterval(() => g.document.querySelector('[role="menu"]')!.insertAdjacentHTML("beforeend", '<div role="menuitem">c</div>'), 150);
    const started = Date.now();
    const out = (await growing.runA(snippetsFor(site).menuCode)) as { steady: boolean; items: unknown[] };
    g.clearInterval(timer);
    expect(out.steady).toBe(false);
    expect(out.items.length).toBeGreaterThan(0);
    // Six looks at most, 400 ms apart (card G3: three equal looks make it steady): under three seconds.
    expect(Date.now() - started).toBeLessThan(3_000);
  });
});

describe("the reply's strip", () => {
  it("drops trailing lines of only private-use characters on every site (claude.ai's turn 5, 11 November)", () => {
    const shape = "NONCE-d35dead7a6bd\n\n\ue056\n\ue0e4\n\ue11d";
    for (const site of Object.values(SITE_DRIVERS)) expect(stripWrapper(site, shape)).toBe("NONCE-d35dead7a6bd");
    expect(stripWrapper(SITE_DRIVERS["claude.ai"], "Claude responded: A\n\nA \ue056 in a line\n \ue0e4 \n")).toBe("A \ue056 in a line");
  });
});

describe("the copy's agreement with the rendered reply (card r2)", () => {
  // Shapes as n1 measured them (12 November 2026): the copy is markdown, fences and the language word kept; the
  // rendered code block shows the language as a label, capitalised on gemini.
  const rendered = "Here is NONCE-1a2b.\nPython\ndef nonce():\n    return \"NONCE-1a2b\"\nThat is all.";
  const copy = "Here is NONCE-1a2b.\n\n```python\ndef nonce():\n    return \"NONCE-1a2b\"\n```\n\nThat is all.";

  it("takes a markdown copy whose letters and digits lie in order within the rendered reply's, case folded", () => {
    expect(copyAgrees(copy, rendered)).toBe(true);
    expect(copyAgrees(copy, rendered.replace("Python", "python"))).toBe(true);
    // Card m2: a copy with more U+FFFD than the page loses; the letters alone would have let it through.
    expect(copyAgrees("3.54.1 \uFFFD October 16, 2026", "3.54.1 \u2013 October 16, 2026")).toBe(false);
    expect(copyAgrees("a \uFFFD b", "a \uFFFD b")).toBe(true);
  });

  it("refuses an empty copy, letters out of order or not in the reply, and a rendered surplus past 40 or 2%", () => {
    expect(copyAgrees("", rendered)).toBe(false);
    expect(copyAgrees("  \n", rendered)).toBe(false);
    expect(copyAgrees("That is all. Here is NONCE-1a2b.", rendered)).toBe(false);
    expect(copyAgrees("something the owner copied", rendered)).toBe(false);
    // claude.ai's wrapper unstripped would be a 41-letter surplus on n1's reply: the rendered side is the stripped reply.
    expect(copyAgrees("NONCE", "Claude responded: NONCE x".padEnd(80, "y"))).toBe(false);
    const long = "word ".repeat(2_000);
    expect(copySurplus(long.replace(/ /g, "").length)).toBe(160);
    expect(copyAgrees(long.slice(0, long.length - 5 * 39), long)).toBe(true);
    expect(copyAgrees(long.slice(0, long.length - 5 * 41), long)).toBe(false);
  });
});

describe("a markdown copy with a link and a list (card k1, plan 12391b9)", () => {
  // bloomwinnow's gemini respond (turn 86, 11:50Z): a list, a link, an emoji; the copy was refused for the link's address.
  const rendered = "Two circles to try:\nRed circle on white, see the guide 😊\nBlue circle on grey\nThat is all.";
  const copy = "Two circles to try:\n\n1. **Red circle** on white, see [the guide](https://example.com/circles?size=2) 😊\n2. Blue circle on grey\n\nThat is all.";

  it("takes the copy: a link by its text, the list's numbers and markers left out", () => {
    expect(copyAgrees(copy, rendered)).toBe(true);
    expect(markdownShown("- a\n  * b\n3) c\n# d\n![e](https://x.y/e.png)")).toBe("a\n  b\nc\nd\ne");
  });

  it("still refuses a copy whose words are not the reply's, a link text that is not there, or letters out of order", () => {
    expect(copyAgrees(copy.replace("That is all.", "That is all, and more besides."), rendered)).toBe(false);
    expect(copyAgrees(copy.replace("[the guide]", "[another page]"), rendered)).toBe(false);
    expect(copyAgrees("Blue circle on grey\nTwo circles to try:", rendered)).toBe(false);
  });
});

describe("a copy with math (card k1 (b), 12:42Z)", () => {
  // gemini's copy writes LaTeX; its page shows KaTeX, each formula twice in the text (MathML and HTML), π for \\pi.
  const copy = "1. Area: $A = \\pi r^2$\n2. Circumference: $C = 2\\pi r$\n\n* Here $r$ is the radius.\n\nNONCE-1";
  const rendered = "Area: A=\u03c0r2A=\u03c0r2\nCircumference: C=2\u03c0rC=2\u03c0r\nHere rr is the radius.\nNONCE-1";

  it("takes the copy, its math left out and the page's doubled formulas allowed", () => {
    expect(copyAgrees(copy, rendered)).toBe(true);
    expect(copyAgrees("Display: $$\\frac{a}{b}$$ and \\(x\\) done", "Display: ab ab and xx done")).toBe(true);
  });

  it("still refuses other words outside the math, and a page that holds far more than the math explains", () => {
    expect(copyAgrees(copy.replace("radius", "diameter"), rendered)).toBe(false);
    expect(copyAgrees(copy, rendered + " " + "extra words ".repeat(20))).toBe(false);
  });
});

describe("the helpers", () => {
  it("computes FNV-1a over code points as the page does", () => {
    expect(fnv1a("")).toBe(2166136261);
    expect(fnv1a("a")).toBe(0xe40c292c);
    expect(fnv1a("foobar")).toBe(0xbf9cf968);
  });

  it("puts system content first under a heading, then the user content, in one message", () => {
    expect(compose([{ role: "user", content: "Answer A." }, { role: "system", content: "Be brief." }])).toBe("Instructions:\nBe brief.\n\nAnswer A.");
    expect(compose([{ role: "user", content: "One." }, { role: "user", content: "Two." }])).toBe("One.\n\nTwo.");
    expect(() => compose([{ role: "system", content: "Only instructions." }])).toThrow();
  });

  it("cuts an input into pieces under the limit that join back to it exactly, at whitespace where there is some", () => {
    const text = "A traveller watches the harbor at dawn. ".repeat(400);
    for (const limit of [3_000, 9_000, 30_000]) {
      const parts = pieces(text, limit);
      expect(parts.join("")).toBe(text);
      expect(parts.every((p) => p.length <= limit)).toBe(true);
      expect(parts.slice(0, -1).every((p) => /\s$/.test(p))).toBe(true);
    }
    expect(pieces("x".repeat(7_000), 3_000).map((p) => p.length)).toEqual([3_000, 3_000, 1_000]);
    expect(pieces("", 3_000)).toEqual([]);
  });

  it("takes a snippet's result before the extension's Tab Context part, quoted or not, and nothing else", () => {
    expect(parseSnippet('{"seat":"box","len":5894,"fnv":1,"head":"x"}\n\nTab Context:\n- Executed on tabId: 1')).toEqual({ seat: "box", len: 5894, fnv: 1, head: "x" });
    expect(parseSnippet(JSON.stringify(JSON.stringify({ seat: "focus", ok: true })))).toEqual({ seat: "focus", ok: true });
    expect(parseSnippet('{"reply":"SEAT-OK"}')).toBeNull();
    expect(parseSnippet("Clicked.")).toBeNull();
  });

  it("strips the wrappers card x3's replies carried, and leaves chatgpt.com's as read", () => {
    expect(stripWrapper(SITE_DRIVERS["gemini.google.com"], "Gemini said\n\nSEAT-OK be3f6f\nzephyrlantern quillmarrow thistlebeacon")).toBe("SEAT-OK be3f6f\nzephyrlantern quillmarrow thistlebeacon");
    expect(stripWrapper(SITE_DRIVERS["claude.ai"], "Claude responded: SEAT-OK b92126\n\nSEAT-OK b92126\nzephyrlantern. quillmarrow. thistlebeacon.\n\n\n\n\njust now")).toBe("SEAT-OK b92126\nzephyrlantern. quillmarrow. thistlebeacon.");
    expect(stripWrapper(SITE_DRIVERS["chatgpt.com"], "SEAT-OK bc8301\nzephyrlantern quillmarrow thistlebeacon")).toBe("SEAT-OK bc8301\nzephyrlantern quillmarrow thistlebeacon");
  });

  // Card au-a (findings 5 and 6): a wrapper is a whole line of its own at the reply's edge, never the reply's own words.
  it("takes a wrapper off only as a whole line at the reply's edge", () => {
    const claude = SITE_DRIVERS["claude.ai"];
    const gemini = SITE_DRIVERS["gemini.google.com"];
    expect(stripWrapper(claude, "Claude responded: It happened just now\n\nIt happened just now")).toBe("It happened just now");
    expect(stripWrapper(claude, "Claude responded: The answer\n\nThe answer.\n\njust now\n")).toBe("The answer.");
    expect(stripWrapper(claude, "Claude responded: x\n\nThe reply ends just now")).toBe("The reply ends just now");
    expect(stripWrapper(gemini, "Gemini said that it rains on Tuesdays.")).toBe("Gemini said that it rains on Tuesdays.");
    // Reply tail, a V4 follow-up (turn 386): the stamp of a long turn, a run of whole lines at the end, on claude.ai alone.
    expect(stripWrapper(claude, "Claude responded: Answer.\n\nAnswer.\n\n2 minutes ago\n8:09 AM")).toBe("Answer.");
    expect(stripWrapper(claude, "Answer.\n8:09\u202fAM")).toBe("Answer.");
    expect(stripWrapper(claude, "Answer.\n8:09\u00a0pm\n")).toBe("Answer.");
    expect(stripWrapper(claude, "Answer.\n\njust now")).toBe("Answer.");
    expect(stripWrapper(claude, "Answer.\n\n1 hour ago")).toBe("Answer.");
    expect(stripWrapper(claude, "Answer.\n\n30 seconds ago\n12:05 PM")).toBe("Answer.");
    expect(stripWrapper(claude, "It happened just now")).toBe("It happened just now");
    expect(stripWrapper(claude, "Meet at\n8:09 AM sharp")).toBe("Meet at\n8:09 AM sharp");
    expect(stripWrapper(claude, "The words\n\n5 minutes ago was it")).toBe("The words\n\n5 minutes ago was it");
    expect(stripWrapper(claude, "At 8:09 AM")).toBe("At 8:09 AM");
    // Not the other sites': a reply of theirs ending so is its own words.
    expect(stripWrapper(gemini, "Done.\n\n2 minutes ago")).toBe("Done.\n\n2 minutes ago");
    expect(stripWrapper(SITE_DRIVERS["chatgpt.com"], "Done.\n8:09 AM")).toBe("Done.\n8:09 AM");
    expect(stripWrapper(gemini, "Gemini said\n\nIt rains.")).toBe("It rains.");
    expect(stripWrapper(gemini, "Gemini said")).toBe("");
  });

  it("refuses a reply whose slices are missing, changed under the read, or do not match its checksum", () => {
    const reply = "z".repeat(1_000);
    const sum = { len: 1_000, fnv: fnv1a(reply) };
    const slices = [{ offset: 0, len: 1_000, part: reply.slice(0, 900) }, { offset: 900, len: 1_000, part: reply.slice(900) }];
    expect(joinReply(slices.slice(0, 1), sum)).toEqual({ ok: false, why: "no slice at 900", kind: "missing" });
    expect(joinReply([slices[0]!, { ...slices[1]!, len: 1_010 }], sum)).toMatchObject({ ok: false });
    expect(joinReply([slices[0]!, { ...slices[1]!, part: "y".repeat(100) }], sum)).toMatchObject({ ok: false, why: "the joined slices do not match the reply's length and checksum" });
  });

  it("holds each site's limits as ruled: paste pieces under what stayed text, typing up to 6,000", () => {
    expect(Object.fromEntries(Object.values(SITE_DRIVERS).map((s) => [s.site, [s.pasteLimit, s.typeLimit]]))).toEqual({
      "chatgpt.com": [9_000, 6_000],
      "gemini.google.com": [30_000, 6_000],
      "claude.ai": [3_000, 6_000],
    });
  });
});

// Card k1b (24 November, claude.ai's turn 246: our card read found the "Asking a question" header, not its choices).
describe("a standing card's shape, read by our code, nothing clicked (card k1b)", () => {
  const gemini = SITE_DRIVERS["gemini.google.com"];
  it("lists the controls from the reply's top to the composer, each with whether it sits in the block the card code found", () => {
    const card = `<div role="group"><button aria-expanded="false">Asking a question</button><button>Copy</button></div><div role="radiogroup"><div role="radio">A weekend by the sea</div><div role="radio">A city break</div></div>`;
    const body = `<main><model-response>Here are a few options.${card}</model-response><div class="ql-editor" contenteditable="true"></div></main>`;
    const { dom, run } = page(gemini, "", body);
    // Card ph2: the card code keeps the block it found in the page code's own state, so the shape read is run booted.
    const s = snippetsFor(gemini, "__s_ab12cd34", TURN_FNS);
    const before = dom.window.document.body.innerHTML;
    run(s.boot!);
    const found = run(s.card) as { found: boolean };
    expect(found.found).toBe(true);
    // Nothing of ours written into the site's page (the manager's ruling): k1b's data-ob-card attribute is gone.
    expect(dom.window.document.body.innerHTML).toBe(before);
    const shape = run(s.shape) as { n: number; items: [string, string, 0 | 1][]; expanded: string | null };
    expect(shape.items.map(([role, label]) => [role, label])).toEqual([["button", "Asking a question"], ["button", "Copy"], ["radio", "A weekend by the sea"], ["radio", "A city break"]]);
    // The radios stand outside the block the card code found: the very gap of turn 246.
    expect(shape.items.filter(([, , inCard]) => inCard === 0).map(([, label]) => label)).toEqual(["A weekend by the sea", "A city break"]);
    expect(shape.expanded).toBe("false");
    // A second card read leaves the page as it was too.
    run(s.card);
    expect(dom.window.document.body.innerHTML).toBe(before);
  });

  // Card k1c (turn 252): the band alone took claude.ai's sidebar, the owner's project names among it, into the event.
  it("never lists a control outside main, or inside a nav, an aside or a navigation role", () => {
    const card = `<div role="group"><button aria-expanded="false">Asking a question</button></div><div role="radiogroup"><div role="radio">A weekend by the sea</div></div>`;
    const sidebar = `<nav><button>New task</button><button aria-label="More options for A private project">…</button></nav><aside><button>Pinned</button></aside><div role="navigation"><button>Recents</button></div>`;
    const body = `${sidebar}<main><model-response>Here are a few options.${card}</model-response><div class="ql-editor" contenteditable="true"></div></main><button>Outside main</button>`;
    const { run } = page(gemini, "", body);
    const s = snippetsFor(gemini);
    run(s.card);
    const shape = run(s.shape) as { items: [string, string, 0 | 1][] };
    expect(shape.items.map(([, label]) => label)).toEqual(["Asking a question", "A weekend by the sea"]);
    expect(JSON.stringify(shape)).not.toMatch(/private project|New task|Pinned|Recents|Outside main/);
  });

  // Card k1c, the manager's guard: the read fails closed.
  it("drops the whole read where a control in the band stands outside the reply's column, or there is no main; keeps 12 at most", () => {
    const place = (dom: { window: { Element: { prototype: Element } } }) => {
      dom.window.Element.prototype.getBoundingClientRect = function (this: Element) {
        const far = this.closest("[data-far]");
        return { left: far ? 900 : 0, right: far ? 950 : 500, top: 0, bottom: 0, width: 50, height: 0, x: 0, y: 0, toJSON() {} } as DOMRect;
      };
    };
    const s = snippetsFor(gemini);
    const card = `<div role="group"><button aria-expanded="false">Asking a question</button></div>`;
    const panel = `<div data-far><button aria-label="More options for A private project">…</button></div>`;
    const far = page(gemini, "", `<main><model-response>Options.${card}</model-response>${panel}<div class="ql-editor" contenteditable="true"></div></main>`);
    place(far.dom as never);
    far.run(s.card);
    expect(far.run(s.shape)).toEqual({ seat: "shape", n: 2, items: [], expanded: null, dropped: true });
    const nomain = page(gemini, "", `<model-response>Options.${card}</model-response><div class="ql-editor" contenteditable="true"></div>`);
    expect(nomain.run(s.shape)).toMatchObject({ seat: "shape", items: [], dropped: true });
    const many = page(gemini, "", `<main><model-response>Options.${card}${Array.from({ length: 20 }, (_, i) => `<div role="radio">Choice ${i + 1}</div>`).join("")}</model-response><div class="ql-editor" contenteditable="true"></div></main>`);
    many.run(s.card);
    const out = many.run(s.shape) as { n: number; items: unknown[] };
    expect(out.n).toBe(21);
    expect(out.items).toHaveLength(12);
  });

  // Card C5 (turn 362, 14 December 2026): claude.ai's Plaid row begins with a letter avatar, so its first text line was "P".
  it("takes the next line as the label where the first is a lone initial of one or two characters (an avatar), else the first as before", async () => {
    const claude = SITE_DRIVERS["claude.ai"];
    const row = (role: string, state: string, ...lines: string[]) => `<div role="${role}" aria-checked="${state}">${lines.map((l) => `<div>${l}</div>`).join("")}</div>`;
    const menu = `<div role="menu">${row("switch", "true", "P", "Plaid")}${row("menuitemcheckbox", "true", "Claude in Chrome")}${row("switch", "true", "AB", "Other connector", "its note")}${row("menuitemcheckbox", "false", "OK")}${row("menuitem", "false", "Search", "Find things")}${row("menuitem", "false", "ABC", "Three letters")}${row("menuitem", "false", "7", "Seven")}</div>`;
    const { runA } = page(claude, "r", PAGES["claude.ai"]!.body("r") + menu);
    const out = (await runA(snippetsFor(claude).menuCode)) as { items: [string, string, string, string][] };
    const by = (label: string) => out.items.find((i) => i[2] === label);
    // An avatar row reads its name, the rest in `more`.
    expect(by("Plaid")).toEqual(["switch", "true", "Plaid", ""]);
    expect(by("Other connector")).toEqual(["switch", "true", "Other connector", "its note"]);
    expect(out.items.some((i) => i[2] === "P" || i[2] === "AB")).toBe(false);
    // A short label with no further line stays itself; three characters is a label; Claude in Chrome is unaffected.
    expect(by("OK")).toEqual(["menuitemcheckbox", "false", "OK", ""]);
    expect(by("ABC")).toEqual(["menuitem", "false", "ABC", "Three letters"]);
    expect(by("Claude in Chrome")).toEqual(["menuitemcheckbox", "true", "Claude in Chrome", ""]);
    expect(by("Search")).toEqual(["menuitem", "false", "Search", "Find things"]);
    // A digit alone is as much an initial.
    expect(by("Seven")).toEqual(["menuitem", "false", "Seven", ""]);
  });

  it("strips zero-width characters from the menu code's labels (worker three's fixture finding)", async () => {
    const claude = SITE_DRIVERS["claude.ai"];
    const menu = `<div role="menu"><div role="menuitemcheckbox" aria-checked="true">​Web search</div><div role="menuitemcheckbox" aria-checked="false" aria-label="﻿Research"></div></div>`;
    const { runA } = page(claude, "r", PAGES["claude.ai"]!.body("r") + menu);
    const out = (await runA(snippetsFor(claude).menuCode)) as { items: [string, string, string, string][] };
    expect(out.items.map((i) => i[2])).toContain("Web search");
    expect(out.items.map((i) => i[2])).toContain("Research");
  });
});

// Card ph2 (the manager's ruling, 24 November): our page code reads a site's page and never writes an attribute or a
// class into it.
describe("no attribute or class written into a site's page (card ph2)", () => {
  it("holds for every site's page code", () => {
    for (const site of Object.values(SITE_DRIVERS)) {
      const s = snippetsFor(site, "__s_ab12cd34", TURN_FNS);
      const codes = Object.values(s).filter((v): v is string => typeof v === "string");
      for (const code of codes) expect(code).not.toMatch(/setAttribute|removeAttribute|toggleAttribute|classList|className\s*=|\.dataset/);
      // Card wk1c (the manager's ruling (c); worker one's own correction of 14:59Z: this test checked strings only):
      // every function-valued page code too, called with a sample argument. Only the two marks and their take-off
      // write, and only an aria-label; nothing else.
      const sample = (key: string) => (key === "unmark" ? "ob-file-1" : ["checkIn", "pick", "stop", "tools"].includes(key) ? "chat" : 1);
      const writers: string[] = [];
      for (const [key, fn] of Object.entries(s).filter(([, v]) => typeof v === "function")) {
        // Card x1: the attach code takes a reference and a number; it posts a message and writes nothing.
        const code = key === "attach" ? s.attach("0".repeat(32), 1) : String((fn as (arg: unknown) => string)(sample(key)));
        if (/setAttribute|removeAttribute|toggleAttribute|classList|className\s*=|\.dataset/.test(code)) writers.push(key);
        expect(code.match(/(?:set|remove)Attribute\("([^"]+)"/g) ?? []).toEqual((code.match(/(?:set|remove)Attribute\("aria-label"/g) ?? []));
      }
      expect(writers.sort()).toEqual(["chipMark", "fileMark", "unmark"]);
    }
  });
});

// Card st2 (st1's measure): a slider's stop as our reading code reads it, open (its place and own line) and shut (the
// model button's words, the stop's name).
describe("a slider stop, read by our code open and shut (card st2)", () => {
  const chatgpt = SITE_DRIVERS["chatgpt.com"];
  it("reads the slider's place and its own line with the picker open, and the model button's lines with it shut", () => {
    const s = snippetsFor(chatgpt, "__s_ab12cd34", READING_FNS);
    const open = `<button aria-label="Select ChatGPT model"><div>Select model</div></button><div role="menu"><div>GPT-6 Luna</div><div>High</div><div role="slider" aria-valuenow="1" aria-valuemax="4"></div><div>Light, 2 of 5.</div><div>Use Left and Right arrow keys to adjust</div><div role="menuitemradio" aria-checked="true">Default</div></div>`;
    const { run } = page(chatgpt, "", `<main>${open}</main>`);
    run(s.boot!);
    expect(run(s.stop("work"))).toEqual({ seat: "stop", mode: "work", slider: [1, 4], line: "Light, 2 of 5.", btn: null });
    const shut = page(chatgpt, "", `<main><button aria-label="Select ChatGPT model"><div>GPT-6.2 Sol</div><div>Light</div></button></main>`);
    shut.run(s.boot!);
    expect(shut.run(s.stop("work"))).toEqual({ seat: "stop", mode: "work", slider: null, line: null, btn: ["GPT-6.2 Sol", "Light"] });
  });
});

// Card st2k (worker one's measure, 17:49Z): `found` gives the model button's first three innerText lines beside `vis`, so
// a turn reads a shut button as the reading does.
describe("the model button's lines in found (card st2k)", () => {
  it("gives the first three innerText lines, the hidden list left out", () => {
    const chatgpt = SITE_DRIVERS["chatgpt.com"];
    const body = `<main><button aria-label="Select ChatGPT model"><div>GPT-6.2 Astra</div><div>Medium</div><div>None</div><div>Minimal</div><div>Light</div></button><div contenteditable="true" role="textbox"></div></main>`;
    const { run } = page(chatgpt, "", body);
    const found = run(snippetsFor(chatgpt).found) as { btn: string[] | null };
    expect(found.btn).toEqual(["GPT-6.2 Astra", "Medium", "None"]);
  });
});

// Card q1c (turns 259 and 263: claude.ai's options card is a question carousel, its choices numbered buttons with their
// text on a second line, "Previous question", "Next question", "Minimize" and "Skip" beside them).
describe("a question carousel, read by our code, nothing clicked (card q1c)", () => {
  const claude = SITE_DRIVERS["claude.ai"];
  const choice = (n: number, text: string) => `<button><div>${n}</div><div>${text}</div></button>`;
  const carousel = (head: string, side = false) =>
    `<div${side ? " data-side" : ""}><div>${head}<button aria-label="Minimize">-</button></div><div><p>What kind of weekend do you want?</p><span>1 of 2</span></div>` +
    `<div>${choice(1, "A weekend by the sea, with long walks")}${choice(2, "A city break")}<div><button>3</button><span>Somewhere new</span></div></div>` +
    `<div><button>Skip</button><button aria-label="Previous question" disabled>&lt;</button><button aria-label="Next question">&gt;</button></div></div>`;
  const header = '<button aria-expanded="false">Asking a question</button>';
  const sidebar = `<nav><button><div>1</div><div>A private project</div></button></nav>`;
  // jsdom lays nothing out: the reply's column at 100 to 700, an element marked data-side at 900 to 1200.
  // Card q1d: an element marked data-wide spans 50 to 1200 (a wrapper with a side panel).
  const laid = (dom: { window: { Element: { prototype: Element } } }) => {
    dom.window.Element.prototype.getBoundingClientRect = function (this: Element) {
      const side = this.closest("[data-side]");
      const wide = this.hasAttribute("data-wide");
      const lwide = this.hasAttribute("data-lwide");
      // Card q1f: an element's own measured place, "left,right" (turn 272's card and reply).
      const at = this.getAttribute("data-at")?.split(",").map(Number);
      const [left, right] = at ? [at[0]!, at[1]!] : side ? [900, 1200] : wide ? [50, 1200] : lwide ? [0, 700] : [100, 700];
      return { left, right, top: 0, bottom: 10, width: right - left, height: 10, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
    };
  };
  it("reads the question, each choice's number and text, Skip, Previous and Next and the count, never a navigation's", () => {
    const body = `${sidebar}<main><nav><button><div>2</div><div>Another private project</div></button></nav><div data-is-streaming="false">Here is a start.</div>${carousel(header)}<div contenteditable="true" role="textbox"></div></main>`;
    const { dom, run } = page(claude, "", body);
    laid(dom as never);
    const before = dom.window.document.body.innerHTML;
    const read = run(snippetsFor(claude).carouselCode);
    expect(read).toEqual({ seat: "carousel", found: true, n: 3, q: "What kind of weekend do you want?", choices: [["1", "A weekend by the sea, with long walks"], ["2", "A city break"], ["3", "Somewhere new"]], skip: 1, prev: 0, next: 1, count: "1 of 2", free: 0 });
    expect(JSON.stringify(read)).not.toContain("private project");
    expect(dom.window.document.body.innerHTML).toBe(before);
  });

  it("answers none with no numbered choice; drops the whole read where its block is main, or stands outside the reply's column", () => {
    const run0 = (body: string) => {
      const p = page(claude, "", body);
      laid(p.dom as never);
      return p.run(snippetsFor(claude).carouselCode);
    };
    expect(run0(`<main><div data-is-streaming="false">A plain answer.</div></main>`)).toEqual({ seat: "carousel", found: false });
    expect(run0(`<main><div data-is-streaming="false">x</div>${header}${choice(1, "A")}${choice(2, "B")}</main>`)).toEqual({ seat: "carousel", found: true, dropped: true, n: 2 });
    // Card q1d: with no reply on the page there is no carousel of a reply to read.
    expect(run0(`<main>${carousel(header)}</main>`)).toEqual({ seat: "carousel", found: false });
    expect(run0(`<main><div data-is-streaming="false">Here is a start.</div>${carousel(header, true)}</main>`)).toEqual({ seat: "carousel", found: true, dropped: true, n: 3, why: { reply: 0, column: 1, nav: 0, box: 0 }, over: 500 });
    const noSkip = run0(`<main><div data-is-streaming="false">x</div>${carousel(header).replace("<button>Skip</button>", "")}</main>`) as { skip: number; n: number };
    expect([noSkip.skip, noSkip.n]).toEqual([0, 3]);
  });

  // Card q1d (worker three's rv10): the block never climbs past the last reply to take the thread; fail closed.
  describe("confined to the carousel after the last reply (card q1d)", () => {
    const read = (body: string) => {
      const p = page(claude, "", body);
      laid(p.dom as never);
      return p.run(snippetsFor(claude).carouselCode) as { found: boolean; dropped?: boolean; q?: string; choices?: [string, string][] };
    };
    const reply = (text: string) => `<div data-is-streaming="false">${text}</div>`;
    const prompt = `<div class="user">My own earlier prompt</div>`;
    it("reads the carousel after the last reply where an earlier one stands in the thread", () => {
      const other = carousel(header).replace("What kind of weekend do you want?", "An earlier question");
      const r = read(`<main>${prompt}${reply("one")}${other}${prompt}${reply("two")}${carousel(header)}</main>`);
      expect(r).toMatchObject({ found: true, q: "What kind of weekend do you want?" });
      expect(JSON.stringify(r)).not.toContain("earlier");
      // The header of an earlier carousel is never taken where the last one shows none.
      const bare = read(`<main>${prompt}${reply("one")}${other}${prompt}${reply("two")}${carousel("")}</main>`);
      expect(bare).toMatchObject({ found: true, n: 3 });
      expect(bare).not.toHaveProperty("dropped");
      expect(JSON.stringify(bare)).not.toContain("earlier");
    });
    it("drops a block that holds the reply itself, as wide as the reply's column", () => {
      const r = read(`<main>${prompt}<div class="turn">${reply("The reply's own words")}${carousel("")}<div>${header}</div></div></main>`);
      expect(r).toMatchObject({ found: true, dropped: true });
      expect(JSON.stringify(r)).not.toContain("own words");
    });
    it("takes no numbered button inside the reply, or in an earlier reply", () => {
      const cited = reply(`See ${choice(1, "a source")} and ${choice(2, "another")}.`);
      for (const body of [`<main>${prompt}${cited}${carousel(header)}</main>`, `<main>${prompt}${cited}${prompt}${reply("two")}${carousel(header)}</main>`]) {
        const r = read(body);
        expect(r).toMatchObject({ found: true, q: "What kind of weekend do you want?" });
        expect(JSON.stringify(r)).not.toContain("source");
        expect(JSON.stringify(r)).not.toContain("earlier prompt");
      }
    });
    it("drops a wide wrapper with a side panel, whether the panel holds a choice, the header, or comes first", () => {
      const panel = (inner: string) => `<div class="panel"><p>A project and its chats</p>${inner}</div>`;
      for (const body of [
        `<main>${reply("x")}<div data-wide>${carousel(header)}${panel(choice(4, "Panel item"))}</div></main>`,
        `<main>${reply("x")}<div data-wide>${carousel("")}${panel(header)}</div></main>`,
        `<main>${reply("x")}<div data-wide>${panel(choice(4, "Panel item"))}${carousel(header)}</div></main>`,
        `<main>${reply("x")}<div data-lwide>${panel(choice(4, "Panel item"))}${carousel(header)}</div></main>`,
      ]) {
        const r = read(body);
        expect(r).toMatchObject({ found: true, dropped: true });
        expect(JSON.stringify(r)).not.toContain("project");
      }
    });
    it("drops a block that holds a navigation", () => {
      const r = read(`<main>${reply("x")}${carousel(header).replace("<div><p>What kind", '<div><nav><a href="#">Recents</a></nav><p>What kind')}</main>`);
      expect(r).toMatchObject({ found: true, dropped: true });
    });
    // Card q1e (worker three's rv10b): the header, the composer and the choices in one wrapper after the thread.
    it("takes no text from the composer's box, or from an element around it", () => {
      for (const box of [
        `<div contenteditable="true"><p>OWNER DRAFT TEXT</p></div>`,
        `<div class="field"><div contenteditable="true"><p>OWNER DRAFT TEXT</p></div></div>`,
        `<div role="textbox">OWNER DRAFT TEXT</div>`,
        `<textarea>OWNER DRAFT TEXT</textarea>`,
      ]) {
        const r = read(`<main>${prompt}${reply("x")}<div>${header}<div>${box}<button aria-label="Send">^</button></div><div>${choice(1, "A")}${choice(2, "B")}</div></div></main>`);
        expect(r).toMatchObject({ found: true, q: "", choices: [["1", "A"], ["2", "B"]] });
        expect(JSON.stringify(r)).not.toContain("OWNER DRAFT");
      }
    });
    it("gives the count form where the only numbered buttons are inside the reply, and none where the reply holds none", () => {
      const r = read(`<main>${prompt}${reply(`See ${choice(1, "a source")} and ${choice(2, "another")}.`)}</main>`);
      expect(r).toEqual({ seat: "carousel", found: true, dropped: true, n: 0, inReply: 2 });
      expect(read(`<main>${prompt}${reply("No card here.")}</main>`)).toEqual({ seat: "carousel", found: false });
    });
    // Card q1f (turn 272, measured by a read-only probe in its own chat): the reply 736-1472, the card's box 720-1488.
    const live = (card: string, over = 0) => read(`<main>${prompt}<div data-is-streaming="false" data-at="736,1472">x</div>${card.replace("<div>", `<div data-at="${720 - over},1488">`)}</main>`);
    it("reads the live card standing 16 px outside the reply's column, and drops one 25 px outside, saying why (card q1f)", () => {
      expect(live(carousel(""))).toMatchObject({ found: true, q: "What kind of weekend do you want?", skip: 1, prev: 0, next: 1, count: "1 of 2" });
      expect(live(carousel(""))).not.toHaveProperty("dropped");
      expect(live(carousel(""), 8)).not.toHaveProperty("dropped");
      expect(live(carousel(""), 9)).toEqual({ seat: "carousel", found: true, dropped: true, n: 3, why: { reply: 0, column: 1, nav: 0, box: 0 }, over: 25 });
    });
    it("anchors the block on the card's own Previous, Next and Skip, exactly so labelled (card q1f)", () => {
      // claude.ai's header has no label: the numbered buttons alone gave the choices' list and no question.
      expect(read(`<main>${reply("x")}${carousel("")}</main>`)).toMatchObject({ q: "What kind of weekend do you want?", skip: 1, prev: 0, next: 1 });
      // A button merely beginning so, outside the card, is no anchor: the block stays the card's own.
      const outside = read(`<main>${reply("x")}<div data-wide>${carousel("")}<div><button>Skip this step</button><button aria-label="Next question please">x</button></div></div></main>`);
      expect(outside).toMatchObject({ found: true, q: "What kind of weekend do you want?" });
      expect(outside).not.toHaveProperty("dropped");
    });
    it("drops a block holding the site's prompt box, its own reason, the draft never read (card q1f)", () => {
      const boxed = carousel(header).replace("<div><button>Skip", `<div contenteditable="true" data-testid="chat-input">OWNER DRAFT TEXT</div><div><button>Skip`);
      const r = read(`<main>${reply("x")}${boxed}</main>`);
      expect(r).toEqual({ seat: "carousel", found: true, dropped: true, n: 3, why: { reply: 0, column: 0, nav: 0, box: 1 }, over: 0 });
    });
    it("names every drop reason it finds, not the first only (card q1f)", () => {
      const held = read(`<main>${prompt}<div class="turn">${reply("words")}${carousel("")}<div>${header}</div></div></main>`);
      expect(held).toMatchObject({ dropped: true, why: { reply: 1, column: 0, nav: 0, box: 0 } });
      const navved = carousel(header).replace("<div><p>What kind", '<div><nav><a href="#">Recents</a></nav><p>What kind');
      expect(read(`<main>${reply("x")}${navved}</main>`)).toMatchObject({ dropped: true, why: { reply: 0, column: 0, nav: 1, box: 0 } });
      expect(read(`<main>${reply("x")}<div data-wide>${navved}<div class="panel"><p>A project</p>${choice(4, "Panel item")}</div></div></main>`)).toMatchObject({ dropped: true, why: { reply: 0, column: 1, nav: 1, box: 0 }, over: 500 });
    });
    // Card q1g (worker three's rv11 on f7267f6): the card's free-text field never reaches a choice's text.
    it("takes no choice text from a free-text field, in or beside the button, keeping the number and counting it (card q1g)", () => {
      const third = '<div><button>3</button><span>Somewhere new</span></div>';
      for (const field of [
        '<div><button>3</button><div contenteditable="true">OWNER TYPED</div></div>',
        '<div><button><div>3</div><div contenteditable="true">OWNER TYPED</div></button></div>',
        '<div><div role="button"><div>3</div><div role="textbox">OWNER TYPED</div></div></div>',
        '<div><button>3</button><span>Something else</span><input value="OWNER TYPED"></div>',
      ]) {
        const r = read(`<main>${reply("x")}${carousel(header).replace(third, field)}</main>`) as unknown as { choices: [string, string][]; free: number };
        expect(r).toMatchObject({ found: true, free: 1 });
        expect(r.choices[2]).toEqual(["3", ""]);
        expect(r.choices.slice(0, 2)).toEqual([["1", "A weekend by the sea, with long walks"], ["2", "A city break"]]);
        expect(JSON.stringify(r)).not.toMatch(/OWNER|Something else/);
      }
      expect(read(`<main>${reply("x")}${carousel(header)}</main>`)).toMatchObject({ free: 0 });
    });
    it("never widens the block for a stray Skip: a file chip's, a banner's, a wrapper's within the column (card q1g)", () => {
      const chip = '<div><span>a-file-name.pdf</span><button>Skip</button></div>';
      const banner = '<div class="banner"><p>Try the new feature</p><button>Skip</button></div>';
      for (const body of [
        `<div>${chip}${carousel("")}</div>`,
        `<div>${banner}${carousel("")}</div>`,
        `<div data-at="80,720"><span>a-file-name.pdf</span>${carousel("")}<button>Skip</button></div>`,
      ]) {
        const r = read(`<main>${reply("x")}${body}</main>`);
        expect(r).toMatchObject({ found: true, q: "What kind of weekend do you want?", skip: 1, prev: 0, next: 1 });
        expect(r).not.toHaveProperty("dropped");
        expect(JSON.stringify(r)).not.toMatch(/a-file-name|new feature/);
      }
    });
    it("grows to the nearest Previous or Next question, not every one; with neither, the numbered buttons and header alone (card q1g)", () => {
      const r = read(`<main>${reply("x")}<div data-wide>${carousel("")}<div><button aria-label="Next question">x</button></div></div></main>`);
      expect(r).toMatchObject({ found: true, q: "What kind of weekend do you want?" });
      expect(r).not.toHaveProperty("dropped");
      const bare = carousel(header).replace('<button aria-label="Previous question" disabled>&lt;</button><button aria-label="Next question">&gt;</button>', "");
      expect(read(`<main>${reply("x")}${bare}</main>`)).toMatchObject({ found: true, q: "What kind of weekend do you want?", prev: -1, next: -1, skip: 1 });
    });
    it("keeps its bounds: at most 8 choices, the question cut to 200 and each choice to 120", () => {
      const many = Array.from({ length: 9 }, (_, i) => choice(i + 1, i === 0 ? "c".repeat(300) : `choice ${i + 1}`)).join("");
      const long = `<div><div>${header}</div><div><p>${"q".repeat(500)}</p></div><div>${many}</div></div>`;
      const r = read(`<main>${reply("x")}${long}</main>`);
      expect(r.choices).toHaveLength(8);
      expect(r.q).toHaveLength(200);
      expect(r.choices![0]![1]).toHaveLength(120);
    });
  });
});

// Card w1c: an unreadable answer by kind only; the join's reason by kind.
describe("an unreadable answer's kind and the join's reason (card w1c)", () => {
  it("tells a withheld notice, an empty answer and other text apart, the tool's tab notes aside", () => {
    expect(unreadKind("[BLOCKED: Cookie/query string data]\n\nTab Context:\n- Executed on tabId: 1")).toBe("withheld");
    expect(unreadKind("Withheld: query string")).toBe("withheld");
    expect(unreadKind("\n\nTab Context:\n- Executed on tabId: 1")).toBe("empty");
    expect(unreadKind("not our json")).toBe("notjson");
    expect(unreadKind("the text was blocked by a filter")).toBe("notjson");
  });
  it("names why a join failed", () => {
    const sum = { len: 4, fnv: fnv1a("abcd") };
    expect(joinReply([], sum)).toMatchObject({ ok: false, kind: "missing" });
    expect(joinReply([{ offset: 0, len: 5, part: "abcd" }], sum)).toMatchObject({ ok: false, kind: "changed" });
    expect(joinReply([{ offset: 0, len: 4, part: "abce" }], sum)).toMatchObject({ ok: false, kind: "checksum" });
    expect(joinReply([{ offset: 0, len: 4, part: "abcd" }], sum)).toEqual({ ok: true, text: "abcd" });
  });
});

describe("gemini's rows with an icon's name before the label (card G2, worker one's look of 15:10Z, 15 December 2026)", () => {
  const site = SITE_DRIVERS["gemini.google.com"];
  const row = (role: string, icon: string, label: string, second = "", checked: string | null = null) =>
    `<div role="${role}"${checked ? ` aria-checked="${checked}"` : ""}><span class="material-symbols-outlined">${icon}</span><div>${label}</div>${second ? `<div>${second}</div>` : ""}</div>`;
  // The "+" menu as worker one read it: three rows of uploads (the third with its arrow), then eight checkbox rows.
  const PLUS = `<div role="menu">${[
    row("menuitem", "attach_file", "Upload files"),
    row("menuitem", "add_to_drive", "Add from Drive", "Sheets, Docs, Slides"),
    `<div role="menuitem"><span>more_horiz</span><div>More uploads</div><span>keyboard_arrow_right</span></div>`,
    row("menuitemcheckbox", "search", "Search Google", "", "false"),
    row("menuitemcheckbox", "image_create", "Create images", "", "false"),
    row("menuitemcheckbox", "movie", "Create videos", "", "false"),
    row("menuitemcheckbox", "music_note", "Create music", "", "false"),
    row("menuitemcheckbox", "canvas", "Canvas", "", "false"),
    row("menuitemcheckbox", "travel_explore", "Deep research", "", "false"),
    row("menuitemcheckbox", "school", "Guided learning", "", "false"),
    row("menuitemcheckbox", "person_search", "Personal Intelligence", "Labs", "true"),
  ].join("")}</div>`;

  it("reads each row's label, not its icon's name, and the second line apart", async () => {
    const out = (await page(site, "x", PLUS).runA(snippetsFor(site).menuCode)) as { items: string[][]; steady: boolean };
    expect(out.steady).toBe(true);
    expect(out.items.map((i) => i[2])).toEqual(["Upload files", "Add from Drive", "More uploads", "Search Google", "Create images", "Create videos", "Create music", "Canvas", "Deep research", "Guided learning", "Personal Intelligence"]);
    expect(out.items[1]).toEqual(["menuitem", null, "Add from Drive", "Sheets, Docs, Slides"]);
    expect(out.items.at(-1)).toEqual(["menuitemcheckbox", "true", "Personal Intelligence", "Labs"]);
    expect(out.items[7]).toEqual(["menuitemcheckbox", "false", "Canvas", ""]);
  });

  // Card MT1: the page's other "+" menu; the order of its rows is assumed, the counts are the daemon's records'.
  it("reads the menu that keeps some rows in \"More tools\", closed and with that submenu open beside it", async () => {
    const top = [
      row("menuitem", "attach_file", "Upload files"),
      row("menuitem", "add_to_drive", "Add from Drive"),
      `<div role="menuitem"><span>more_horiz</span><div>More uploads</div><span>keyboard_arrow_right</span></div>`,
      ...["Search Google", "Create images", "Create videos", "Create music", "Canvas"].map((l) => row("menuitemcheckbox", "search", l, "", "false")),
      `<div role="menuitem"><span>more_horiz</span><div>More tools</div><span>keyboard_arrow_right</span></div>`,
    ].join("");
    const inside = [row("menuitemcheckbox", "travel_explore", "Deep research", "", "false"), row("menuitemcheckbox", "school", "Guided learning", "", "false"), row("menuitemcheckbox", "person_search", "Personal Intelligence", "Labs", "true")].join("");
    const read = async (html: string) => ((await page(site, "x", html).runA(snippetsFor(site).menuCode)) as { items: string[][] }).items;
    const closed = await read(`<div role="menu">${top}</div>`);
    const open = await read(`<div role="menu">${top}</div><div role="menu">${inside}</div>`);
    expect(closed).toHaveLength(9);
    expect(closed.at(-1)).toEqual(["menuitem", null, "More tools", ""]);
    expect(open.slice(9).map((i) => i[2])).toEqual(["Deep research", "Guided learning", "Personal Intelligence"]);
    expect(moreOf(site.tools, [closed])).toMatchObject({ shown: true, read: false });
    expect(moreOf(site.tools, [closed, open])).toMatchObject({ shown: true, read: true });
  });

  it("leaves a row that is nothing but an icon's name as it is, so it is never read as empty", async () => {
    const lone = `<div role="menu"><div role="menuitem">more_horiz</div><div role="menuitem">search</div></div>`;
    const out = (await page(site, "x", lone).runA(snippetsFor(site).menuCode)) as { items: string[][] };
    expect(out.items.map((i) => i[2])).toEqual(["more_horiz", "search"]);
  });

  it("reads the model picker's checked rows by their label, the icon first or last, and the thinking level apart", () => {
    const picker = `<div role="menu">${[
      row("menuitemradio", "check_small", "Everyday help", "4 Hydrogen", "true"),
      `<div role="menuitemradio" aria-checked="false"><div>Deeper analysis</div><div>4 Neon</div></div>`,
      `<div role="menuitem"><div>Thinking level</div><div>Low</div><span>keyboard_arrow_right</span></div>`,
    ].join("")}</div><div role="menu">${[row("menuitemradio", "check_small", "Low", "Fast and efficient", "true"), `<div role="menuitemradio" aria-checked="false"><div>Medium</div><div>Balanced depth</div></div>`].join("")}</div>`;
    const out = page(site, "x", picker).run(snippetsFor(site).picked!) as { checked: string[]; items: string[] };
    expect(out.checked).toEqual(["Everyday help\n4 Hydrogen", "Low\nFast and efficient"]);
    expect(out.items[0]).toBe("Thinking level\nLow");
  });

  it("is the same rule on the runner's side", () => {
    expect(withoutIconLines(["check_small", "Low", "Fast and efficient"])).toEqual(["Low", "Fast and efficient"]);
    expect(withoutIconLines(["search", "Search Google"])).toEqual(["Search Google"]);
    expect(withoutIconLines(["Low", "keyboard_arrow_right"])).toEqual(["Low"]);
    expect(withoutIconLines(["more_horiz"])).toEqual(["more_horiz"]);
    expect(withoutIconLines(["Canvas"])).toEqual(["Canvas"]);
    expect(withoutIconLines(["Deep", "research"])).toEqual(["Deep", "research"]);
  });
});

describe("gemini's Lexical composer, its form and its late-rendering menu (card G3, worker one's look of 15 December 2026)", () => {
  const site = SITE_DRIVERS["gemini.google.com"];
  const LEXICAL = `<form><div role="textbox" contenteditable="true" aria-label="Ask Gemini" aria-multiline="true" data-test-id="prompt-input" data-lexical-editor="true" class="x9f619"></div><button aria-label="Open input menu to select tools and upload types"></button><button aria-label="Selected model: Hydrogen" data-test-id="bard-mode-menu-button"><span>Hydrogen</span></button><button aria-label="Dictate"></button></form>`;

  it("finds the composer by its test id or its role and label, with no ql-editor, and reads the model button by its test id too", () => {
    const { run } = page(site, "x", LEXICAL);
    expect(run(snippetsFor(site).found)).toMatchObject({ seat: "found", box: true, send: false, model: "Hydrogen", btns: ["Open input menu to select tools and upload types", "Selected model: Hydrogen", "Dictate"] });
    expect(run(snippetsFor(site).focus)).toEqual({ seat: "focus", ok: true });
    const byRole = page(site, "x", `<div role="textbox" contenteditable="true" aria-label="Ask Gemini"></div>`);
    expect(byRole.run(snippetsFor(site).box)).toMatchObject({ seat: "box", found: true });
    const noLabel = page(site, "x", `<button data-test-id="bard-mode-menu-button"><span>Hydrogen</span></button>`);
    expect(noLabel.run(snippetsFor(site).found)).toMatchObject({ model: "Hydrogen" });
  });

  it("reads the text the paste put in the box, and the send control once there is text, the form's buttons named where there is none", () => {
    const { dom, run } = page(site, "x", LEXICAL);
    const box = dom.window.document.querySelector('[data-test-id="prompt-input"]') as HTMLElement;
    box.textContent = "Say SEAT-OK.";
    expect(run(snippetsFor(site).box)).toMatchObject({ seat: "box", found: true, len: gateLength("Say SEAT-OK."), act: 0 });
    dom.window.document.querySelector("form")!.insertAdjacentHTML("beforeend", '<button aria-label="Send message"></button>');
    expect(run(snippetsFor(site).found)).toMatchObject({ send: true });
    const none = page(site, "x", "<p>no form</p>");
    expect(none.run(snippetsFor(site).found)).toMatchObject({ box: false, btns: null });
  });

  it("reads a menu's rows only once three looks in a row agree: nine rows with two more rendered half a second later are eleven, steady", async () => {
    const rows = (n: number) => Array.from({ length: n }, (_, i) => `<div role="menuitemcheckbox" aria-checked="false">row ${i}</div>`).join("");
    const late = page(site, "r", `<div role="menu">${rows(9)}</div>`);
    const w = late.dom.window;
    w.setTimeout(() => w.document.querySelector('[role="menu"]')!.insertAdjacentHTML("beforeend", rows(2)), 500);
    const out = (await late.runA(snippetsFor(site).menuCode)) as { steady: boolean; items: unknown[] };
    expect(out.steady).toBe(true);
    expect(out.items).toHaveLength(11);
  });

  it("adds the thinking level its entry shows to the picker's checked rows where the list is not open, and not twice where it is", () => {
    const entry = `<div role="menuitem"><div>Thinking level</div><div>Low</div><span>keyboard_arrow_right</span></div>`;
    const model = `<div role="menuitemradio" aria-checked="true"><span>check_small</span><div>Everyday help</div><div>4 Hydrogen</div></div>`;
    const shut = page(site, "x", `<div role="menu">${model}${entry}</div>`).run(snippetsFor(site).picked!) as { checked: string[] };
    expect(shut.checked).toEqual(["Everyday help\n4 Hydrogen", "Low"]);
    const open = page(site, "x", `<div role="menu">${model}${entry}</div><div role="menu"><div role="menuitemradio" aria-checked="true"><span>check_small</span><div>Low</div><div>Fast and efficient</div></div></div>`).run(snippetsFor(site).picked!) as { checked: string[] };
    expect(open.checked).toEqual(["Everyday help\n4 Hydrogen", "Low\nFast and efficient"]);
    // chatgpt.com has no such entry and no such line.
    expect(snippetsFor(SITE_DRIVERS["chatgpt.com"]).picked).not.toContain("Thinking level");
  });
});

describe("gemini's reply on the page without custom message tags (card G4, worker one's look at turn 375's page, 15 December 2026)", () => {
  const site = SITE_DRIVERS["gemini.google.com"];
  const BAR = `<div aria-label="Response actions" data-testid="chat-response-action-bar" role="toolbar"><button aria-label="Good response" data-testid="response-thumbs-up-button">thumb_up</button><button aria-label="Bad response">thumb_down</button><button aria-label="Redo">refresh</button><button aria-label="Copy response" data-testid="response-copy-button">content_copy</button><button aria-label="Show more options">more_vert</button></div>`;
  const turn = (reply: string, bar = BAR) => `<main><div role="presentation"><article aria-label="Conversation"><div data-testid="latest-turn-exchange"><section aria-label="You" data-test-id="user-query"><div><div data-testid="user-prompt-bubble"><p>Say READY</p></div></div></section><section aria-label="Gemini" data-test-id="model-response"><div><div><p><span>${reply}</span></p></div></div>${bar}</section></div></article></div></main><div role="textbox" contenteditable="true" aria-label="Ask Gemini" data-test-id="prompt-input"></div>`;

  it("counts the reply by its section, not by a tag that is gone, and says whether the action bar stands in it", () => {
    const done = page(site, "x", turn("READY")).run(snippetsFor(site).done) as { replies: number; streaming: boolean | null; stop: boolean };
    expect(done).toMatchObject({ replies: 1, streaming: false, stop: false });
    const writing = page(site, "x", turn("REA", "")).run(snippetsFor(site).done) as { replies: number; streaming: boolean | null };
    expect(writing).toMatchObject({ replies: 1, streaming: true });
    // The user's own section does not count as a reply; no reply yet is no streaming mark.
    const none = page(site, "x", `<main><section aria-label="You" data-test-id="user-query"><p>Say READY</p></section></main>`).run(snippetsFor(site).done) as { replies: number; streaming: boolean | null };
    expect(none).toMatchObject({ replies: 0, streaming: null });
    // The page of old tags still counts.
    expect((page(site, "x", "<main><model-response>old</model-response></main>").run(snippetsFor(site).done) as { replies: number }).replies).toBe(1);
  });

  it("reads the reply's words whole, without the action bar's icon names", () => {
    const { dom, run } = page(site, "x", turn("READY"));
    const named = snippetsFor(site, "__s_ab12cd34", TURN_FNS);
    run(named.boot!);
    const sum = run(named.replySum) as { len: number };
    const part = (run(named.reply(0)) as { part: string }).part;
    expect(sum.len).toBe(5);
    expect(part).toBe("READY");
    expect(dom.window.document.querySelectorAll(site.reply)).toHaveLength(1);
  });

  it("names the first user message by its section for a long run's check", () => {
    const { run } = page(site, "x", turn("READY"));
    const long = snippetsFor(site).long!;
    expect(run(long(5))).toMatchObject({ seat: "long", first: expect.any(Number) });
    // The page's path with it, for the run's record before its start control is pressed; the path alone.
    expect(run(long(5))).toMatchObject({ path: "/app" });
    expect((run(long(5)) as { first: number }).first).toBeGreaterThan(0);
  });
});

describe("the reading's own pick code on gemini's picker, icon names and all (card G6, the reading of 15 December 2026)", () => {
  const site = SITE_DRIVERS["gemini.google.com"];
  const pickOf = (state: Parameters<(typeof PICKERS)["gemini.google.com"]>[0]) => {
    const dom = installPage(new JSDOM(`<!doctype html><body>${PICKERS["gemini.google.com"](state)}</body>`, { url: "https://gemini.google.com/app", runScripts: "outside-only" }));
    const s = snippetsFor(site, "__s_ab12cd34", READING_FNS);
    dom.window.eval(s.boot!);
    return JSON.parse(String(dom.window.eval(s.pick("chat")))) as { checked: string[]; seat: string };
  };

  it("names the checked model past its icon, and the thinking level in the open list", () => {
    const out = pickOf({ mode: "chat", model: "Everyday help", effort: "Low", icons: true });
    expect(out.checked).toContain("Low");
    expect(out.checked.some((c) => /^[a-z]+(_[a-z0-9]+)+$/.test(c))).toBe(false);
    expect(out.checked).toContain("Everyday help");
  });

  it("still reads the thinking level where its own list is not open, from its entry's second line, once", () => {
    const shut = pickOf({ mode: "chat", model: "Everyday help", effort: "Low", icons: true, closed: true });
    expect(shut.checked.filter((c) => c === "Low")).toHaveLength(1);
    const open = pickOf({ mode: "chat", model: "Everyday help", effort: "Low", icons: true });
    expect(open.checked.filter((c) => c === "Low")).toHaveLength(1);
  });
});
