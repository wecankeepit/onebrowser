/** The one look at the history pages: look.js on pages of our own in jsdom, the daemon's check of what it says, and that each page is looked at once. */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it } from "vitest";
import { PageLine } from "../src/seats/page-line.ts";
import { cleaned, isForm, LOOKS, promptLook, registerLookRoute, type LookDeps, type LookName } from "../src/seats/prompt-look.ts";

const read = (name: string) => readFileSync(new URL(`../extension/${name}`, import.meta.url), "utf8");
type Said = Record<string, unknown>;

/** A word that stands in every private place of the pages below, and must stand in nothing said. */
const SECRET = "Zanzibar";
const UUID = "0a1b2c3d-1111-4222-8333-0123456789ab";

function open(body: string, url: string) {
  const { window } = new JSDOM(`<!doctype html><title>${SECRET}</title><body>${body}</body>`, { url, runScripts: "outside-only", pretendToBeVisual: true });
  window.HTMLElement.prototype.getClientRects = () => [{}] as unknown as DOMRectList;
  Object.defineProperty(window.HTMLElement.prototype, "innerText", { get(this: HTMLElement) { return this.textContent; } });
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
  Object.defineProperty(window.document, "scrollingElement", { value: window.document.documentElement });
  const listeners: ((order: unknown, sender: object, answer: (said: Said) => void) => void)[] = [];
  Object.assign(window, { chrome: { runtime: { id: "own", onMessage: { addListener: (f: (typeof listeners)[0]) => listeners.push(f) }, sendMessage: async () => undefined } } });
  window.eval(read("look.js"));
  const tell = (order: object, sender: object = { id: "own" }) => {
    let said: Said | undefined;
    for (const l of listeners) l(order, sender, (a) => (said = JSON.parse(JSON.stringify(a)) as Said));
    return said;
  };
  return { document: window.document, tell, order: (what: string) => tell({ do: "history", what })! };
}

const LIST = `<nav><h2>Starred</h2><a href="/chat/${UUID}" id="starred" title="${SECRET} plan">${SECRET} plan</a><h2>Recents</h2>
  <a href="/chat/11111111-1111-4222-8333-0123456789ab" id="newest" aria-label="${SECRET} today"><span>${SECRET} today</span><span>2 hours ago</span></a><a href="/chat/${UUID}">Older ${SECRET}</a></nav>`;
const CHAT = `${LIST}<main><div data-turn-id="${UUID}"><div data-testid="user-message" title="${SECRET}"><p>${SECRET}, 9 June</p></div><time datetime="2026-12-30T18:38:12Z">8:09 PM</time></div>
  <div data-testid="user-message"><p>Tell me about ${SECRET}</p></div><div data-note="${SECRET}">reply ${SECRET}</div></main>`;
const ACTIVITY = `<div data-date="20261230"><h2>Today</h2><c-wiz data-token="AbC123def456GHi789"><div>Asked ${SECRET}…</div><div>8:09 AM</div><button aria-label="Delete activity item Asked ${SECRET}">x</button><a href="#">Details</a></c-wiz></div>`;

describe("look.js", () => {
  it("answers only its own worker, and holds nothing that sends, types, deletes or listens to the page", () => {
    const p = open(CHAT, `https://claude.ai/chat/${UUID}`);
    expect(p.tell({ do: "history", what: "survey" }, { id: "another" })).toBeUndefined();
    expect(p.tell({ do: "history", what: "survey" }, { id: "own", tab: { id: 1 } })).toBeUndefined();
    expect(p.tell({ do: "history", what: "constructor" })).toBeUndefined();
    expect(p.tell({ do: "send" })).toBeUndefined();
    const code = read("look.js");
    expect(code).not.toMatch(/fetch\(|postMessage|addEventListener|dispatchEvent|console\.|localStorage|innerHTML|\.value\s*=/);
    expect(code.match(/\.click\(\)/g)).toHaveLength(1);
    expect(code.match(/scrollTo\(/g)).toHaveLength(1);
  });

  it.each([
    ["the list", LIST, "https://claude.ai/new"],
    ["a chat", CHAT, `https://claude.ai/chat/${UUID}`],
    ["an activity page", ACTIVITY, LOOKS.gemini],
  ])("says no word of %s, and the daemon has nothing to drop", (_what, body, url) => {
    const p = open(body, url);
    for (const what of ["look", "survey"]) expect(JSON.stringify(p.order(what))).not.toMatch(new RegExp(`${SECRET}|Asked|Tell|Older|plan`, "i"));
    expect(cleaned(p.order("survey"))["dropped"]).toBe(0);
  });

  it("says where the ids and the times are", () => {
    const said = cleaned(open(CHAT, `https://claude.ai/chat/${UUID}`).order("survey"));
    expect(said).toMatchObject({ at: "chat", chats: 3, apart: 1, timeElements: 1, times: [["9:99 AM", 1]], chatTimes: [["9 hours ago", 1]] });
    expect(said["attrs"]).toEqual(expect.arrayContaining([["div[data-turn-id]=uuid", 1], ["div[data-testid]=user-message", 2], ["time[datetime]=9999-99-99T99:99:99Z", 1], ["div[data-note]=a", 1]]));
    expect(said["mine"]).toContainEqual([2, 2]);
    expect((said["ups"] as string[][])[1]).toEqual(["div[data-turn-id]=uuid"]);
    const google = cleaned(open(ACTIVITY, LOOKS.speaker).order("survey"));
    expect(google).toMatchObject({ at: "activity", deletes: 1, details: 1, cut: 1, times: [["9:99 AM", 1], ["today", 1]] });
    expect(google["attrs"]).toEqual(expect.arrayContaining([["div[data-date]=yyyymmdd", 1], ["c-wiz[data-token]=id", 1]]));
  });

  it("opens the newest chat that isn't pinned or starred, once, and scrolls Google's pages alone, once", () => {
    const p = open(LIST, "https://claude.ai/new");
    const clicks: string[] = [];
    for (const a of p.document.querySelectorAll("a")) a.addEventListener("click", (e) => (e.preventDefault(), clicks.push(a.id)));
    expect(p.order("scroll")).toEqual({ scrolled: false });
    expect([p.order("open"), p.order("open")]).toEqual([{ clicked: true }, { clicked: false }]);
    expect(clicks).toEqual(["newest"]);
    const g = open(ACTIVITY, LOOKS.speaker);
    for (const el of g.document.querySelectorAll("button,a")) el.addEventListener("click", () => clicks.push("google"));
    expect([g.order("open"), g.order("scroll"), g.order("scroll")]).toEqual([{ clicked: false }, { scrolled: true }, { scrolled: false }]);
    expect(clicks).toEqual(["newest"]);
  });

  it("sees a sign-in page and a check", () => {
    expect(open('<a href="#">Log in</a>', "https://chatgpt.com/").order("look")).toMatchObject({ ask: true, chk: false });
    expect(open('<iframe title="Cloudflare challenge"></iframe>', "https://chatgpt.com/").order("look")).toMatchObject({ chk: true });
  });
});

describe("the daemon's check", () => {
  it("takes a form and nothing else", () => {
    for (const form of ["uuid", "9:99 AM", "Month 9, 9999", "9999-99-99T99:99:99Z", "user-message", "a-9", "text"]) expect(isForm(form), form).toBe(true);
    for (const text of [SECRET, "8:09 AM", "call mum", "user@message", "9 é", ""]) expect(isForm(text), text).toBe(false);
  });

  it("drops page text wherever it is put", () => {
    const said = cleaned({ at: SECRET, nodes: SECRET, extra: SECRET, attrs: [[`div[title]=${SECRET}`, 1], ["div[title]=text", 2], [`${SECRET}[id]=a`, 1], "x"], times: [[SECRET, 1]], chatTimes: SECRET, mine: [[SECRET, 1], [1, 2]], ups: [[SECRET, "div[id]=a"], SECRET] });
    expect(JSON.stringify(said)).not.toContain(SECRET);
    expect(said).toMatchObject({ at: null, nodes: null, attrs: [["div[title]=text", 2]], mine: [[1, 2]], ups: [["div[id]=a"], []], dropped: 5 });
  });
});

describe("the look, once", () => {
  const folders: string[] = [];
  afterEach(() => folders.splice(0).forEach((f) => rmSync(f, { recursive: true, force: true })));

  /** An extension that answers each order by `on`. */
  function setUp(on: (order: Said) => Said) {
    const folder = join(mkdtempSync(join(tmpdir(), "ob-look-")), "prompt-look");
    folders.push(join(folder, ".."));
    const line = new PageLine(() => true);
    line.look();
    const orders: Said[] = [];
    const events: string[] = [];
    const deps: LookDeps = { line, folder, hurry: 200, record: (e) => events.push(`${e.level} ${e.msg}`), exclusive: (job) => {
      const done = job();
      const { ref } = line.look();
      void (async () => {
        let n = 0;
        let said: Said = {};
        while (ref) {
          const order = await line.next(ref, n, said);
          if (!order || (order.do === "close" && order.n === 0)) return;
          n = order.n;
          if (order.do !== "wait") orders.push(order);
          said = order.do === "close" ? { closed: true } : order.do === "wait" ? {} : on(order);
        }
      })();
      return done;
    } };
    return { deps, orders, events, folder };
  }
  const page = (at: string, more: Said = {}) => ({ at, nodes: 9, chats: 3, ask: false, chk: false, ...more });
  const good = (google: boolean) => {
    let followed = false;
    return (o: Said): Said => (o["do"] === "open" ? { opened: true } : o["what"] === "open" ? ((followed = true), { clicked: true }) : o["what"] === "scroll" ? { scrolled: true } : page(google ? "activity" : followed ? "chat" : "list"));
  };

  it.each(Object.keys(LOOKS) as LookName[])("reads %s before and after its one step, and never again", async (name) => {
    const google = name === "speaker" || name === "gemini";
    const s = setUp(good(google));
    const answer = await promptLook(s.deps, name);
    expect(answer).toMatchObject({ ok: true, surveys: [{ at: google ? "activity" : "list" }, { at: google ? "activity" : "chat" }] });
    expect(s.orders[0]).toMatchObject({ do: "open", url: LOOKS[name] });
    expect(s.orders.filter((o) => o["what"] === "open" || o["what"] === "scroll").map((o) => o["what"])).toEqual([google ? "scroll" : "open"]);
    expect(s.orders.at(-1)).toMatchObject({ do: "close" });
    const before = s.orders.length;
    expect(await promptLook(s.deps, name)).toMatchObject({ ok: false, opened: false, why: "this page has had its one look" });
    expect(s.orders).toHaveLength(before);
  });

  it("stops at a check or a sign-in without its step, and that was the look", async () => {
    for (const more of [{ chk: true }, { ask: true }, { gone: "away" }]) {
      const s = setUp((o) => (o["do"] === "open" ? { opened: true } : page("list", more)));
      expect(await promptLook(s.deps, "chatgpt")).toMatchObject({ ok: false, opened: true, surveys: [] });
      expect(s.orders.some((o) => o["what"] === "open")).toBe(false);
      expect(s.orders.at(-1)).toMatchObject({ do: "close" });
      expect(await promptLook(s.deps, "chatgpt")).toMatchObject({ why: "this page has had its one look" });
    }
  });

  it("isn't used up where the extension opened nothing", async () => {
    const s = setUp(() => ({ opened: false }));
    expect(await promptLook(s.deps, "claude")).toMatchObject({ ok: false, opened: false });
    expect(existsSync(join(s.folder, "claude.json"))).toBe(false);
  });

  it("is asked for on this computer alone, by a page's name", async () => {
    let handler: ((request: never, reply: never) => unknown) | undefined;
    let here = false;
    const s = setUp(good(true));
    registerLookRoute({ post: (_p, h) => (handler = h as typeof handler) }, s.deps, async () => here);
    const post = async (body: unknown) => {
      let code = 200;
      const reply = { code: (c: number) => ((code = c), reply), header: () => reply, send: () => reply };
      await handler!({ body } as never, reply as never);
      return code;
    };
    expect(await post({ page: "speaker" })).toBe(403);
    here = true;
    expect(await post({ page: "toString" })).toBe(400);
    expect(await post({ page: "https://example.com/" })).toBe(400);
    expect(s.orders).toEqual([]);
    expect(await post({ page: "speaker" })).toBe(200);
  });

  it("the worker opens the four addresses the daemon names, and look.js runs there and on no other Google page", () => {
    const list = JSON.parse(/const LOOKS = (\[.*?\]);/.exec(read("worker.js"))![1]!) as string[];
    expect(list.sort()).toEqual(Object.values(LOOKS).sort());
    const manifest = JSON.parse(read("manifest.json")) as { content_scripts: { matches: string[]; js: string[] }[]; permissions: string[] };
    expect(manifest.content_scripts.find((c) => c.js.includes("look.js"))!.matches).toEqual(["https://myactivity.google.com/product/*", "https://chatgpt.com/*", "https://claude.ai/*"]);
    expect(manifest.permissions).toEqual(["alarms", "storage"]);
  });
});
