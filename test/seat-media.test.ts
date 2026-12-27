/**
 * The reply's media read (card t1), on the page as measured (card a1-2, 12 November 2026 07:51Z): chatgpt.com's
 * ordinary Work chat has no article, and its picture is a conversation item of its own beside the reply's text; the
 * Outputs panel shows the same picture as a 16 px thumbnail. Run in jsdom, where an image's width is its attribute.
 */
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { snippetsFor } from "../src/seats/snippets.ts";
import { SITE_DRIVERS } from "../src/seats/sites.ts";

const media = (site: keyof typeof SITE_DRIVERS, body: string) => {
  const dom = new JSDOM(`<!doctype html><body>${body}</body>`, { runScripts: "outside-only" });
  return JSON.parse(dom.window.eval(snippetsFor(SITE_DRIVERS[site]).mediaCode) as string) as { seat: string; images: number; downloads: number };
};
const reply = (text: string) => `<div data-markdown-text-style="assistant-message">${text}</div>`;

describe("the reply's media (card t1, a1-2)", () => {
  it("counts chatgpt.com's picture shown beside the reply's text in an ordinary Work chat, not the panel's thumbnail", () => {
    const page = `<main><div class="list">
      <div class="item"><div>a question</div></div>
      <div class="item"><img width="480" height="320"></div>
      <div class="item">${reply("NONCE-1")}</div>
      <aside><img width="16" height="16"></aside></div></main>`;
    expect(media("chatgpt.com", page)).toEqual({ seat: "media", images: 1, downloads: 0, documents: 0 });
  });

  // Card w1 (10:21Z): a reply that is only a picture made no reply element in 18 polls; the picture whole from the first.
  it("counts chatgpt.com's picture when the reply is only a picture and makes no reply element", () => {
    const page = `<main><div class="list"><div class="item"><div>a question</div></div><div class="item"><img width="480" height="320"></div><aside><img width="16" height="16"></aside></div></main>`;
    expect(media("chatgpt.com", page)).toEqual({ seat: "media", images: 1, downloads: 0, documents: 0 });
    const done = (site: keyof typeof SITE_DRIVERS) => {
      const dom = new JSDOM(`<!doctype html><body>${page}</body>`, { runScripts: "outside-only" });
      return JSON.parse(dom.window.eval(snippetsFor(SITE_DRIVERS[site]).done) as string) as Record<string, unknown>;
    };
    expect(done("chatgpt.com")).toMatchObject({ seat: "done", replies: 0, pics: 1 });
    // Only where the site's replies can be bare pictures; gemini's model-response holds its own.
    expect(done("gemini.google.com")).toMatchObject({ replies: 0, pics: 0 });
  });

  it("does not count a picture inside or before the last reply as a bare one", () => {
    const dom = new JSDOM(`<!doctype html><body><main><div><img width="480" height="320"></div>${reply("text")}</main></body>`, { runScripts: "outside-only" });
    expect(JSON.parse(dom.window.eval(snippetsFor(SITE_DRIVERS["chatgpt.com"]).done) as string)).toMatchObject({ replies: 1, pics: 0 });
  });

  it("counts only the pictures after the previous reply", () => {
    const page = `<main><div class="list">
      <div class="item"><img width="480" height="320"></div><div class="item">${reply("one")}</div>
      <div class="item"><div>a question</div></div>
      <div class="item">${reply("two")}</div></div></main>`;
    expect(media("chatgpt.com", page)).toEqual({ seat: "media", images: 0, downloads: 0, documents: 0 });
  });

  it("reads an article's pictures as before, and nothing outside it", () => {
    const page = `<main><article>${reply("one")}<img width="512" height="512"></article><img width="300" height="300"></main>`;
    expect(media("chatgpt.com", page)).toEqual({ seat: "media", images: 1, downloads: 0, documents: 0 });
    expect(media("chatgpt.com", `<main><article>${reply("one")}</article><img width="300" height="300"></main>`)).toEqual({ seat: "media", images: 0, downloads: 0, documents: 0 });
  });

  it("reads gemini's pictures inside its model-response, not counting a picture's own download control as a file (card m1)", () => {
    const page = `<main><model-response><div class="image"><single-image><img width="1024" height="1024"></single-image><div class="controls"><button aria-label="Copy image"></button><button aria-label="Download full size image"></button></div></div></model-response></main>`;
    expect(media("gemini.google.com", page)).toEqual({ seat: "media", images: 1, downloads: 0, documents: 0 });
  });

  // Card m1 (plan 62f387b): bloomwinnow's gemini text replies (turns 75, 86, 88) counted a picture with none drawn; a
  // drawn picture is an img in gemini's single-image element (12:22Z), and nothing outside the reply is looked at there.
  it("counts only gemini's own drawn pictures: not a link card's thumbnail, nor a picture elsewhere in main", () => {
    const text = `<main><img width="400" height="300"><model-response><p>Two lines</p><link-block><a href="#"><img width="120" height="120">Circle</a></link-block></model-response><img width="400" height="300"></main>`;
    expect(media("gemini.google.com", text)).toEqual({ seat: "media", images: 0, downloads: 0, documents: 0 });
    const drawn = `<main><model-response><single-image><button class="image-button"><img class="image" width="708" height="395"></button></single-image></model-response></main>`;
    expect(media("gemini.google.com", drawn)).toEqual({ seat: "media", images: 1, downloads: 0, documents: 0 });
    // chatgpt.com still looks beside its reply, where its pictures stand bare (3d1b333, w1; turn 76's layout).
    expect(media("chatgpt.com", `<main><div><img width="480" height="320"></div><div data-markdown-text-style="assistant-message">t</div></main>`)).toEqual({ seat: "media", images: 1, downloads: 0, documents: 0 });
  });

  it("counts a download control beside the pictures that is not one of theirs: a file", () => {
    const deep = (inner: string) => `<div><div><div><div><div>${inner}</div></div></div></div></div>`;
    const page = `<main><model-response><div class="image"><single-image><img width="1024" height="1024"></single-image><button aria-label="Download full size image"></button></div>${deep('<a download="notes.csv" aria-label="Download notes.csv">notes.csv</a>')}</model-response></main>`;
    expect(media("gemini.google.com", page)).toEqual({ seat: "media", images: 1, downloads: 1, documents: 0 });
    expect(media("gemini.google.com", `<main><model-response><p>text</p><a download="a.pdf">a.pdf</a></model-response></main>`)).toEqual({ seat: "media", images: 0, downloads: 1, documents: 0 });
  });

  // Card f2: chatgpt.com's making turn shows a file card with "Open preview" and "Download file" (17 November).
  it("counts a file card's control by its own text, once where a link sits in a button, and never a picture's own", () => {
    const card = `<div class="file-card"><span>figures.csv</span><button>Open preview</button><button>Download file</button></div>`;
    expect(media("chatgpt.com", `<main><article>${reply("here it is")}${card}</article></main>`)).toEqual({ seat: "media", images: 0, downloads: 1, documents: 0 });
    const nested = `<button aria-label="Download"><a download="x.csv">Download</a></button>`;
    expect(media("chatgpt.com", `<main><article>${reply("t")}${nested}</article></main>`)).toEqual({ seat: "media", images: 0, downloads: 1, documents: 0 });
    // A button whose text only mentions a download further in is not one.
    expect(media("chatgpt.com", `<main><article>${reply("t")}<button>How to download</button></article></main>`)).toEqual({ seat: "media", images: 0, downloads: 0, documents: 0 });
  });

  // Card f2: gemini's Canvas and Deep research report open in a panel beside the reply, with no copy or download of
  // their own in view (17 November): counted as documents, anywhere on the page; other sites name none.
  it("counts gemini's document panel as a document, not a file", () => {
    const page = `<main><model-response><p>Here is your report.</p></model-response><immersive-panel><button>Share &amp; Export</button></immersive-panel></main>`;
    expect(media("gemini.google.com", page)).toEqual({ seat: "media", images: 0, downloads: 0, documents: 1 });
    expect(media("chatgpt.com", `<main><article>${reply("t")}</article><immersive-panel></immersive-panel></main>`)).toEqual({ seat: "media", images: 0, downloads: 0, documents: 0 });
  });

  // Card f3 (turn 167): chatgpt.com's chat has no article; its file card stands beside the reply's text in the turn.
  it("counts a file card's download control in the reply's own turn block, not in another reply's", () => {
    const turn = (text: string, card: string) => `<div class="turn"><div>${reply(text)}</div>${card}</div>`;
    const card = `<div class="file-card"><button>Open preview of figures.csv</button><button aria-label="Download file"></button></div>`;
    expect(media("chatgpt.com", `<main><div class="list">${turn("earlier", card)}${turn("here it is", card)}</div></main>`)).toEqual({ seat: "media", images: 0, downloads: 1, documents: 0 });
    expect(media("chatgpt.com", `<main><div class="list">${turn("earlier", card)}${turn("no file", "")}</div></main>`)).toEqual({ seat: "media", images: 0, downloads: 0, documents: 0 });
  });

  // Card f3 (the manager's conditions): the block never reaches another reply or anything outside the turn, and the
  // click's mark addresses exactly the set the count read.
  it("bounds the turn block at another reply and at main, and marks control n of the counted set only", () => {
    // One reply only: a download control beside the composer, outside the turn, is not the reply's.
    const page = `<main><div class="thread"><div class="turn"><div>${reply("here")}</div><div class="card"><button aria-label="Download file"></button></div></div></div><form><div class="composer"><button aria-label="Download transcript"></button></div></form></main>`;
    expect(media("chatgpt.com", page)).toEqual({ seat: "media", images: 0, downloads: 1, documents: 0 });
    // Two replies: the earlier reply's card is never counted or marked.
    const two = `<main><div class="list"><div class="t"><div>${reply("one")}</div><div><button aria-label="Download file">a</button></div></div><div class="t"><div>${reply("two")}</div><div><button aria-label="Download file">b</button><a download="x.csv">x.csv</a></div></div></div></main>`;
    expect(media("chatgpt.com", two)).toEqual({ seat: "media", images: 0, downloads: 2, documents: 0 });
    const dom = new JSDOM(`<!doctype html><body>${two}</body>`, { runScripts: "outside-only" });
    dom.window.HTMLElement.prototype.scrollIntoView = () => {};
    const marks = snippetsFor(SITE_DRIVERS["chatgpt.com"]);
    expect(JSON.parse(dom.window.eval(marks.fileMark(1)) as string)).toEqual({ seat: "mark", ok: true, n: 1 });
    expect(JSON.parse(dom.window.eval(marks.fileMark(2)) as string)).toEqual({ seat: "mark", ok: true, n: 2 });
    expect(JSON.parse(dom.window.eval(marks.fileMark(3)) as string)).toEqual({ seat: "mark", ok: false, n: 3 });
    const labels = [...dom.window.document.querySelectorAll("button,a")].map((e) => e.getAttribute("aria-label"));
    expect(labels).toEqual(["Download file", "Download file ob-file-1", "x.csv ob-file-2"]);
    // Card wk1c (the manager's ruling (c)): each mark taken off by our code after its click, the label as it was (and
    // none where there was none); a second take-off finds nothing.
    expect(JSON.parse(dom.window.eval(marks.unmark("ob-file-1")) as string)).toEqual({ seat: "unmark", ok: true });
    expect(JSON.parse(dom.window.eval(marks.unmark("ob-file-2")) as string)).toEqual({ seat: "unmark", ok: true });
    expect([...dom.window.document.querySelectorAll("button,a")].map((e) => e.getAttribute("aria-label"))).toEqual(["Download file", "Download file", null]);
    expect(JSON.parse(dom.window.eval(marks.unmark("ob-file-1")) as string)).toEqual({ seat: "unmark", ok: false });
    expect(() => marks.unmark("ob-x-1")).toThrow();
  });

  // Card g3's follow-up: the poll's own `done` counts the reply's download controls and the site's document panels, by
  // the same set the media read uses, so a reply that is only a file or a document is content.
  it("counts a file card and a document panel in the poll's own reading", () => {
    const done = (site: keyof typeof SITE_DRIVERS, body: string) => {
      const dom = new JSDOM(`<!doctype html><body>${body}</body>`, { runScripts: "outside-only" });
      return JSON.parse(dom.window.eval(snippetsFor(SITE_DRIVERS[site]).done) as string) as { files: number; docs: number };
    };
    const card = `<div class="file-card"><button>Open preview of figures.csv</button><button aria-label="Download file"></button></div>`;
    expect(done("chatgpt.com", `<main><div class="list"><div class="t"><div>${reply("")}</div>${card}</div></div></main>`)).toMatchObject({ files: 1, docs: 0 });
    expect(done("chatgpt.com", `<main><div class="list"><div class="t"><div>${reply("")}</div></div></div></main>`)).toMatchObject({ files: 0, docs: 0 });
    expect(done("gemini.google.com", `<main><model-response><p></p></model-response><immersive-panel></immersive-panel></main>`)).toMatchObject({ files: 0, docs: 1 });
  });

  // Card g4b: gemini's source chips (a button opening a one-source popover), measured 15:14Z to 15:18Z, 18 November.
  it("lists gemini's chips by site name, marks chip n's button, and reads a popover's one anchor", () => {
    const S = snippetsFor(SITE_DRIVERS["gemini.google.com"]);
    const chipEl = (name: string) => `<source-inline-chip><button aria-label="View source details for citation from ${name}. Press Enter to open sources dialog.">${name}</button></source-inline-chip>`;
    const dom = new JSDOM(`<!doctype html><body><main><model-response><p>one ${chipEl("Britannica")}</p></model-response><model-response><p>two ${chipEl("Worldometer")} ${chipEl("Statistics Iceland")}</p></model-response></main></body>`, { runScripts: "outside-only" });
    dom.window.HTMLElement.prototype.scrollIntoView = () => {};
    const run = (code: string) => JSON.parse(dom.window.eval(code) as string) as Record<string, unknown>;
    expect(run(S.chipsList)).toEqual({ seat: "chips_list", labels: ["Worldometer", "Statistics Iceland"] });
    expect(run(S.chipMark(2))).toEqual({ seat: "chip", ok: true, n: 2 });
    expect(run(S.chipMark(3))).toEqual({ seat: "chip", ok: false, n: 3 });
    expect([...dom.window.document.querySelectorAll("button")].map((b) => b.getAttribute("aria-label")!.endsWith("ob-chip-2"))).toEqual([false, false, true]);
    // Card wk1c: taken off again by our code, the chip's own label as it was.
    expect(run(S.unmark("ob-chip-2"))).toEqual({ seat: "unmark", ok: true });
    expect([...dom.window.document.querySelectorAll("button")].map((b) => b.getAttribute("aria-label")!.includes("ob-chip"))).toEqual([false, false, false]);
    // No popover yet; then one with one source's anchor; then one holding a field as well.
    expect(run(S.popover)).toEqual({ seat: "popover", open: false, anchors: [], other: false });
    const body = dom.window.document.body;
    body.insertAdjacentHTML("beforeend", `<div role="dialog"><a href="https://www.statice.is/pop">Statistics Iceland</a></div>`);
    const d = body.lastElementChild as HTMLElement;
    d.getClientRects = (() => [{}]) as unknown as typeof d.getClientRects;
    expect(run(S.popover)).toMatchObject({ seat: "popover", open: true, anchors: [["https://www.statice.is/pop", ""]], other: false });
    d.insertAdjacentHTML("beforeend", `<input type="email">`);
    expect(run(S.popover)).toMatchObject({ open: true, other: true });
  });
});

