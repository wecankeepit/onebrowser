/** The three trial days of reading the owner's own prompts: prompts.js on pages of our own in jsdom, and the daemon's days, folder, changes and counts. */
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it } from "vitest";
import { PageLine } from "../src/seats/page-line.ts";
import { LOOKS } from "../src/seats/prompt-look.ts";
import { changedChats, entriesOf, momentOf, promptFolder, PromptReads, READ_PAGES, registerReadsRoutes, type OwnTurn } from "../src/seats/prompt-reads.ts";
import { fnv1a } from "../src/seats/snippets.ts";

const read = (name: string) => readFileSync(new URL(`../extension/${name}`, import.meta.url), "utf8");
type Said = Record<string, unknown>;
const id = (n: number) => `${String(n).padStart(8, "0")}-1111-4222-8333-0123456789ab`;

function open(body: string, url: string) {
  const { window } = new JSDOM(`<!doctype html><body>${body}</body>`, { url, runScripts: "outside-only", pretendToBeVisual: true });
  window.HTMLElement.prototype.getClientRects = () => [{}] as unknown as DOMRectList;
  Object.defineProperty(window.HTMLElement.prototype, "innerText", { get(this: HTMLElement) { return this.textContent; } });
  const listeners: ((order: unknown, sender: object, answer: (said: Said) => void) => void)[] = [];
  Object.assign(window, { chrome: { runtime: { id: "own", onMessage: { addListener: (f: (typeof listeners)[0]) => listeners.push(f) }, sendMessage: async () => undefined } } });
  window.eval(read("look.js"));
  window.eval(read("prompts.js"));
  const tell = (order: object, sender: object = { id: "own" }) => {
    let said: Said | undefined;
    for (const l of listeners) l(order, sender, (a) => (said = JSON.parse(JSON.stringify(a)) as Said));
    return said;
  };
  return { document: window.document, tell, order: (what: string, more: object = {}) => tell({ do: "prompts", what, ...more })! };
}

const card = (token: string, inner: string, time = "8:09 PM • ") => `<c-wiz data-date="20261230" data-token="${token}"><div>Gemini Apps</div>${inner}<div>${time}<a role="button" aria-label="Item details">Details</a></div><button aria-label="Delete activity item">x</button></c-wiz>`;
const ACTIVITY = `<div data-date="20261230">Today</div>
  ${card("t1", "<div>Prompted what is a quokka?</div><div>The reply about quokkas</div>")}
  ${card("t2", `<div>Said <a href="#">turn on the lamp</a></div>`, "10:15 AM •")}
  ${card("t3", "<div>Used Gemini Apps</div><div>Said nothing</div>")}
  ${card("t4", `<div title="x">Prompted a long question that goes on and…</div><span aria-label="Prompted a long question that goes on and on and ends"></span>`)}
  ${card("t5", "<div>Something else</div>")}`;
const LIST = `<nav><h2>Pinned</h2><a href="/c/${id(9)}">p</a><h2>Recents</h2><a href="/c/${id(1)}" id="one">secret title</a><a href="/c/${id(2)}" id="two">other title</a></nav>`;
const turn = (n: number, text: string, more = "") => `<div data-turn-key="${id(100 + n)}"><div data-chatgpt-search-unit-key="${id(100 + n)}:0:user" data-chatgpt-search-message-ids="${id(200 + n)}"><div data-content-search-unit-key="${id(100 + n)}:0:user">${more}<div data-user-message-bubble="true">${text}</div></div></div><div data-chatgpt-assistant-response="">the reply</div></div>`;

describe("prompts.js", () => {
  it("reads the owner's words of each activity entry, never the reply, and says what it doesn't know", () => {
    const entries = entriesOf(open(ACTIVITY, LOOKS.gemini).order("entries")["cards"] as Said[]);
    expect(entries.map((e) => [e.id, e.kind, e.text, e.time, e.cut, e.fromLabel])).toEqual([
      ["t1", "prompt", "what is a quokka?", "8:09 PM", false, false],
      ["t2", "prompt", "turn on the lamp", "10:15 AM", false, false],
      ["t3", "other", "", "8:09 PM", false, false],
      ["t4", "prompt", "a long question that goes on and on and ends", "8:09 PM", false, true],
      ["t5", "unsure", "Something else", "8:09 PM", false, false],
    ]);
    expect(JSON.stringify(entries)).not.toMatch(/reply about/);
  });

  it("takes a cut text whole from a label, across line breaks and without the end all labels share; else it stays cut", () => {
    const words = ["one long question about lamps", "two long questions about cats", "three long questions about tea"];
    const cards = words.map((w, n) => card(`c${n}`, `<div>Prompted ${w}\nand…</div><span aria-label="Delete activity item Prompted ${w} and the rest of ${n}, 8:09 PM Gemini Apps"></span>`));
    const entries = entriesOf(open([...cards, card("c9", "<div>Prompted a question no label holds…</div>")].join(""), LOOKS.gemini).order("entries")["cards"] as Said[]);
    expect(entries.map((e) => [e.text, e.cut])).toEqual([...words.map((w, n) => [`${w} and the rest of ${n}`, false]), ["a question no label holds…", true]]);
    // The shapes say places, tags and lengths, and no word of the page.
    for (const e of entries) expect(e.shape).toMatch(/^prompt (?:label|cut) at 1 of \d+; (?:[a-z]+\*?[@=]?\d+ ?)+; labels (?:=?\d+…? ?)*$/);
  });

  it("lists chats by id alone, opens one by its id, and reads the owner's messages with id and place", () => {
    const p = open(`${LIST}<main>${turn(1, "first")}<div data-turn-key="${id(102)}"></div>${turn(3, "third", "<img><button>Show more</button>")}</main>`, `https://chatgpt.com/c/${id(1)}`);
    expect(p.order("list")).toMatchObject({ ids: [id(1), id(2)], pinned: 1 });
    expect(JSON.stringify(p.order("list"))).not.toContain("title");
    const clicks: string[] = [];
    for (const a of p.document.querySelectorAll("a,button")) a.addEventListener("click", (e) => (e.preventDefault(), clicks.push(a.id)));
    expect([p.order("open", { id: id(2) }), p.order("open", { id: id(7) }), p.order("open", { id: "x" })]).toEqual([{ clicked: true }, { clicked: false }, { clicked: false }]);
    expect(clicks).toEqual(["two"]);
    const chat = p.order("chat");
    expect(chat).toMatchObject({ chat: id(1), turns: 3, empty: 1, messages: [{ id: id(201), position: 1, text: "first", cut: false, beside: 0 }, { id: id(203), position: 3, text: "third", cut: true, beside: 1 }] });
    expect(JSON.stringify(chat)).not.toContain("the reply");
  });

  it("answers its own worker alone, not on claude.ai, and holds nothing that sends, types, scrolls or deletes", () => {
    const p = open(LIST, "https://chatgpt.com/");
    expect(p.tell({ do: "prompts", what: "list" }, { id: "another" })).toBeUndefined();
    expect(p.tell({ do: "prompts", what: "list" }, { id: "own", tab: {} })).toBeUndefined();
    expect(p.tell({ do: "prompts", what: "constructor" })).toBeUndefined();
    expect(p.order("entries")).toEqual({ refused: true });
    expect(open(LIST, "https://claude.ai/new").tell({ do: "prompts", what: "list" })).toBeUndefined();
    const code = read("prompts.js");
    expect(code).not.toMatch(/fetch\(|postMessage|addEventListener|dispatchEvent|console\.|localStorage|innerHTML|\.value\s*=|scroll(?:To|By|Into)/);
    expect(code.match(/\.click\(\)/g)).toHaveLength(1);
  });

  it("the worker opens the three addresses the daemon names, for this order", () => {
    expect((JSON.parse(/const PROMPTS = (\[.*?\]);/.exec(read("worker.js"))![1]!) as string[]).sort()).toEqual([...READ_PAGES].sort());
    expect(READ_PAGES.some((url) => url.includes("claude"))).toBe(false);
  });
});

describe("what changed in the list", () => {
  it.each([
    ["nothing", "abc", "abc", "", true],
    ["a new chat", "abc", "xabc", "x", true],
    ["an old one taken up again", "abc", "bac", "b", true],
    ["both, and one fallen off the end", "abc", "xcab", "xc", true],
    ["one deleted, so that older ones come up", "abc", "acde", "", true],
    ["all of it", "abc", "xyz", "xyz", false],
  ])("%s", (_what, before, now, changed, reached) => {
    expect(changedChats([...before], [...now])).toEqual({ changed: [...changed], reached });
  });
});

it("a shown time as a moment", () => {
  expect(momentOf("20261230", "12:05 AM")).toBe(new Date(2026, 11, 30, 0, 5).getTime());
  expect(momentOf("20261230", "8:09 PM")).toBe(new Date(2026, 11, 30, 20, 9).getTime());
  expect(momentOf("20261230", null)).toBeNull();
});

describe("the trial", () => {
  const roots: string[] = [];
  afterEach(() => roots.splice(0).forEach((f) => rmSync(f, { recursive: true, force: true })));

  const SECRET = "Zanzibar";
  function setUp(answer: (order: Said) => Said, turns: OwnTurn[] = []) {
    const root = mkdtempSync(join(tmpdir(), "ob-reads-"));
    roots.push(root);
    const folder = join(root, "prompts");
    const line = new PageLine(() => true);
    line.look();
    const orders: Said[] = [];
    const events: string[] = [];
    let now = new Date(2026, 11, 31, 0, 30);
    const make = () => new PromptReads({ line, folder, hurry: 500, now: () => now, ownTurns: () => turns, record: (e) => events.push(`${e.level} ${e.msg}`), exclusive: (job) => {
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
          said = order.do === "close" ? { closed: true } : order.do === "wait" ? {} : answer(order);
        }
      })();
      return done;
    } });
    const reads = make();
    return { reads, make, folder, orders, events, at: (d: Date) => (now = d), opened: () => orders.filter((o) => o["do"] === "openPrompts").map((o) => o["url"]), files: (site: string) => readdirSync(folder).filter((f) => f.startsWith(`read-${site}`)).sort().map((f) => JSON.parse(readFileSync(join(folder, f), "utf8")) as { prompts: Said[]; counts: Record<string, number>; reachedLast: boolean | null; finished: boolean }) };
  }
  /** A site that works: the entries and the list as they stand. */
  const site = (state: { entries: Said[]; ids: string[]; look?: Said }) => {
    let chat: string | null = null;
    return (o: Said): Said => {
      if (o["do"] === "openPrompts") return (chat = null), { opened: true };
      if (o["do"] === "history") return { at: chat ? "chat" : "list", nodes: 5, chats: state.ids.length, ask: false, chk: false, ...state.look };
      if (o["what"] === "entries") return { zone: "America/New_York", cards: state.entries };
      if (o["what"] === "list") return { zone: "America/New_York", ids: state.ids, pinned: 0 };
      if (o["what"] === "open") return (chat = String(o["id"])), { clicked: true };
      return { chat, turns: 1, empty: 0, messages: [{ id: chat!.replace(/^0/, "a"), position: 1, text: `${SECRET} of ${chat}`, cut: false, beside: 0 }] };
    };
  };
  const entry = (n: number, more: Said = {}): Said => ({ id: `t${n}`, date: "20261230", parts: [{ tag: "div", own: `Said ${more["text"] ?? `${SECRET} ${n}`}`, chars: 12 }, { tag: "div", own: `${n}:09 PM •`, time: true, chars: 9 }], labels: [], ...more });

  it("does nothing until it is started, once ever", async () => {
    const s = setUp(site({ entries: [entry(1)], ids: [id(1)] }));
    await s.reads.tick();
    expect(s.orders).toEqual([]);
    expect(existsSync(s.folder)).toBe(false);
    expect([s.reads.start(), s.reads.start(), s.make().start()]).toEqual([true, false, false]);
  });

  it("reads three pages once a day on three days, after two at night, and then never again", async () => {
    const state = { entries: [entry(3), entry(2)], ids: [id(1), id(2)] };
    const s = setUp(site(state));
    s.reads.start();
    await s.reads.tick();
    expect(s.opened()).toEqual(READ_PAGES);
    s.at(new Date(2026, 11, 31, 23, 0));
    await s.reads.tick();
    s.at(new Date(2027, 0, 1, 1, 59));
    await s.reads.tick();
    expect(s.opened()).toHaveLength(3);
    s.at(new Date(2027, 0, 1, 2, 0));
    state.ids = [id(3), id(2), id(1)];
    state.entries = [entry(5), entry(3), entry(2)];
    await s.make().tick();
    expect(s.opened()).toHaveLength(6);
    // The first read learned the list and opened nothing; the second opened what stands higher or is new, oldest first.
    expect(s.orders.filter((o) => o["what"] === "open" && o["do"] === "prompts").map((o) => o["id"])).toEqual([id(2), id(3)]);
    const [one, two] = s.files("chatgpt");
    expect(one).toMatchObject({ finished: true, prompts: [], counts: { listed: 2, opened: 0 } });
    expect(two).toMatchObject({ reachedLast: true, counts: { changed: 2, opened: 2, prompts: 2, new: 2, unsure: 1 } });
    expect(two!.prompts[0]).toMatchObject({ chat: id(2), position: 1, date: null, between: [new Date(2026, 11, 31, 0, 30).toISOString(), new Date(2027, 0, 1, 2, 0).toISOString()] });
    expect(s.files("gemini")[1]).toMatchObject({ reachedLast: true, counts: { prompts: 3, new: 1, both: 2, sameId: 2 } });
    for (const d of [2, 3, 4]) {
      s.at(new Date(2027, 0, d, 3, 0));
      await s.make().tick();
    }
    expect(s.opened()).toHaveLength(9);
    expect(s.reads.status()).toMatchObject({ over: true });
  });

  it("says a gap, keeps words out of events and answers, and keeps its folder closed", async () => {
    const state = { entries: [entry(1)], ids: [id(1)] };
    const s = setUp(site(state));
    s.reads.start();
    await s.reads.tick();
    s.at(new Date(2027, 0, 1, 3, 0));
    state.entries = [entry(9), entry(8)];
    await s.reads.tick();
    expect(s.files("speaker")[1]!.reachedLast).toBe(false);
    expect(s.events.some((e) => e.includes("a gap"))).toBe(true);
    expect(JSON.stringify([s.events, s.reads.status()])).not.toContain(SECRET);
    expect(readFileSync(join(s.folder, "trial.json"), "utf8")).not.toContain(SECRET);
    if (process.platform === "win32") return;
    expect(statSync(s.folder).mode & 0o777).toBe(0o700);
    for (const f of readdirSync(s.folder)) expect(statSync(join(s.folder, f)).mode & 0o777).toBe(0o600);
    chmodSync(s.folder, 0o755);
    s.at(new Date(2027, 0, 2, 3, 0));
    const before = s.opened().length;
    await expect(s.reads.tick()).rejects.toThrow(/another account/);
    expect(s.opened()).toHaveLength(before);
  });

  it("knows a prompt again that was cut at the last read, by its place alone, and that is no gap", async () => {
    const long = (text: string) => entry(1, { text });
    const state = { entries: [long(`${SECRET} and more…`)], ids: [id(1)] };
    const s = setUp(site(state));
    s.reads.start();
    await s.reads.tick();
    s.at(new Date(2027, 0, 1, 3, 0));
    state.entries = [entry(2), { ...long(`${SECRET} and more words`), id: "other" }];
    await s.reads.tick();
    expect(s.files("gemini")[1]).toMatchObject({ reachedLast: true, counts: { new: 1, both: 1, sameId: 0 } });
    expect(JSON.stringify(s.reads.status())).not.toContain(SECRET);
  });

  it("knows the daemon's own turn by its checksum, or by time and length", async () => {
    const at = new Date(2026, 11, 30, 13, 10).toISOString();
    const own = { id: 1, site: "gemini.google.com", startedAt: at, inputChars: 10, inputFnv: fnv1a(`${SECRET} 1`) };
    const s = setUp(site({ entries: [entry(1), entry(1, { text: "Zanzibar_!" }), entry(5)], ids: [id(1)] }), [own]);
    s.reads.start();
    await s.reads.tick();
    expect(s.files("gemini")[0]!.prompts.map((p) => p["turn"])).toEqual([{ id: 1, match: "exact" }, { id: 1, match: "likely" }, null]);
    expect(s.files("speaker")[0]!.counts["ownTurns"]).toBe(0);
  });

  it("an extension that opens nothing leaves the day open; a sign-in or a check uses it and reads nothing", async () => {
    const old = setUp((o) => (o["do"] === "openPrompts" ? { gone: "closed" } : {}));
    old.reads.start();
    await old.reads.tick();
    expect(old.reads.status().reports).toEqual([]);
    expect(old.reads.due()).toBe("speaker");
    await old.reads.tick();
    expect(old.opened()).toHaveLength(1);
    for (const look of [{ chk: true }, { ask: true }]) {
      const s = setUp(site({ entries: [entry(1)], ids: [id(1)], look }));
      s.reads.start();
      await s.reads.tick();
      expect(s.reads.status().reports.map((r) => [r.finished, r.counts["prompts"]])).toEqual([[false, 0], [false, 0], [false, 0]]);
      expect(s.orders.some((o) => o["do"] === "prompts")).toBe(false);
      expect(s.reads.due()).toBeNull();
    }
  });

  it("is started and told of on this computer alone", async () => {
    const s = setUp(site({ entries: [entry(1)], ids: [id(1)] }));
    const handlers: Record<string, (request: never, reply: never) => unknown> = {};
    let here = false;
    registerReadsRoutes({ get: (_p, h) => (handlers["get"] = h as never), post: (_p, h) => (handlers["post"] = h as never) }, s.reads, async () => here);
    const ask = async (way: string, body?: unknown) => {
      let code = 200;
      const reply = { code: (c: number) => ((code = c), reply), header: () => reply, send: () => reply };
      await handlers[way]!({ body } as never, reply as never);
      return code;
    };
    expect([await ask("get"), await ask("post", { start: true })]).toEqual([403, 403]);
    here = true;
    expect([await ask("post", {}), await ask("post", { start: true }), await ask("post", { start: true }), await ask("get")]).toEqual([400, 200, 409, 200]);
  });

  it("keeps the folder in the owner's home, whatever the daemon's data folder is", () => {
    expect(promptFolder("darwin", { ONEBROWSER_DATA_DIR: "/Volumes/x" }, "/Users/o")).toBe("/Users/o/Library/Application Support/onebrowser-prompts");
  });
});
