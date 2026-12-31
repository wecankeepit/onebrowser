/**
 * The page driver, the daemon's side: the line to the extension and its route, what a turn does with each thing the page may show, and the runner's choice
 * between it and Claude's driver. The extension is a stand-in that answers orders; Claude is a stand-in that notes it was started. The extension's own files
 * are tested in page-driver-extension.test.ts.
 */
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { ChildProcess } from "node:child_process";
import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { browseSchema, seatsSchema } from "../src/config/schema.ts";
import { HANDOFF_ORIGIN } from "../src/seats/handoff.ts";
import { LOOK_OFF_MIN, LOOK_ON_MIN, PAGE_PATH, PageLine, registerPageRoute, type PageOrder, type PageSaid } from "../src/seats/page-line.ts";
import { PAGE_SITES, pageTakes, pageTurn, pageWhyNot, recipeOf, TEMPORARY_ON, withoutLead } from "../src/seats/page-turn.ts";
import { codeHeartbeat, noteSeatEnding } from "../src/seats/front-door.ts";
import { SITE_DRIVERS } from "../src/seats/sites.ts";
import { compose, fnv1a } from "../src/seats/snippets.ts";
import { SeatRunner, type SeatTurnRequest } from "../src/seats/turn.ts";
import { Store } from "../src/store/index.ts";

const SITE = "gemini.google.com";
const GEMINI = SITE_DRIVERS[SITE];
const REF = "0123456789abcdef0123456789abcdef";
const INPUT = [{ role: "system" as const, content: "Answer in two lines." }, { role: "user" as const, content: "Say one.\n\n- two\n- three" }];
const TEXT = compose(INPUT);
const HURRY = 200;

/** A new chat as the page shows it; a test changes what it is about. */
const NEW_CHAT = { box: true, boxLen: 0, model: "Hydrogen", form: true, other: 0, otherMode: false, temp: false, home: true, talk: false, ask: false, dlg: false, chk: false, limit: false, hidden: true, pressed: false, stop: false, replies: 0, bar: false, len: 0, sum: 0 };
const DONE = { ...NEW_CHAT, temp: true, talk: true, home: false, pressed: true, replies: 1, bar: true, len: 40, sum: 7 };

type Said = PageSaid | null;
/** What the stand-in extension answers, by order; a `read` may be a list, its last standing. Null: it never answers again. */
interface Page {
  open?: Said;
  before?: PageSaid[];
  temporary?: Said;
  on?: PageSaid;
  put?: Said;
  box?: Said;
  send?: Said;
  after?: PageSaid[];
  reply?: Said;
  close?: Said;
  /** Every read after Send, in place of `after`. */
  reads?: () => PageSaid;
  halt?: () => void;
  menu?: (order: Extract<PageOrder, { do: "menu" }>) => PageSaid;
  sending?: () => void;
}

/** The stand-in: it looks, then answers each order. `did` is every order it was given. */
function extension(line: PageLine, page: Page = {}) {
  const did: PageOrder[] = [];
  let temporary = false;
  let sent = false;
  const before = [...(page.before ?? [NEW_CHAT])];
  const after = [...(page.after ?? [{ ...DONE, stop: true, bar: false, len: 4 }, DONE])];
  const shift = (list: PageSaid[]) => (list.length > 1 ? list.shift()! : list[0]!);
  const answer = (order: PageOrder): Said => {
    switch (order.do) {
      case "open":
        return page.open === undefined ? { opened: true } : page.open;
      case "read":
        return sent ? (page.reads?.() ?? shift(after)) : temporary ? (page.on ?? { ...NEW_CHAT, temp: true }) : shift(before);
      case "temporary":
        temporary = true;
        return page.temporary === undefined ? { clicked: true, found: 1, buttons: 9, unnamed: 0 } : page.temporary;
      case "put":
        return page.put === undefined ? { put: true, taken: true } : page.put;
      case "box":
        // The page's editor doubles the line breaks, as measured on the stand-in page.
        return page.box === undefined ? { text: TEXT.replace(/\n/g, "\n\n"), send: true } : page.box;
      case "menu":
        return page.menu!(order);
      case "send":
        page.sending?.();
        sent = true;
        return page.send === undefined ? { pressed: true } : page.send;
      case "halt":
        page.halt?.();
        return { halted: true };
      case "reply":
        return page.reply === undefined ? { text: "Gemini said\n\n## One\n\n- two", counts: { headings: 1, lists: 1, "a name": 3, odd: "x" }, len: 40, sum: 7, model: "Hydrogen", images: 0, documents: 0 } : page.reply;
      case "close":
        return page.close === undefined ? { closed: true } : page.close;
      default:
        return {};
    }
  };
  void (async () => {
    let ref: string | undefined;
    for (let i = 0; i < 400 && !ref; i++) {
      ({ ref } = line.look());
      if (!ref) await new Promise((done) => setTimeout(done, 2));
    }
    let n = 0;
    let said: PageSaid = {};
    while (ref) {
      const next = line.next(ref, n, said);
      const order = next && (await next);
      if (!order || (order.do === "close" && order.n === 0)) return;
      if (order.do !== "wait") did.push(order);
      const got = answer(order);
      if (got === null) return;
      ({ n } = order);
      said = got;
    }
  })();
  return { did, names: () => did.map((o) => o.do) };
}

const line = (now?: () => number) => {
  const l = new PageLine(() => true, now);
  l.look();
  return l;
};
const selection = { by: { site: SITE, mode: "chat", tools: [] }, tools: [] } as unknown as Parameters<typeof pageTurn>[0]["selection"];
async function turn(page: Page = {}, over: Partial<Parameters<typeof pageTurn>[0]> = {}) {
  const l = line();
  const ext = extension(l, page);
  const statuses: string[] = [];
  const got = await pageTurn({ line: l, driver: GEMINI, selection, text: TEXT, ordinary: false, deadline: Date.now() + 20_000, cancelled: () => false, onStatus: (s) => statuses.push(s), hurry: HURRY, ...over });
  return { ...got, statuses, ext, line: l };
}

describe("the line", () => {
  it("names a turn once, hands each order out once, and ends the reference with the turn", async () => {
    const l = new PageLine(() => true, Date.now, () => REF);
    expect(l.present).toBe(false);
    expect(l.look()).toEqual({ every: LOOK_ON_MIN });
    expect(l.present).toBe(true);
    const tab = l.offer();
    // Before the extension was told the reference nothing is served for it.
    expect(l.next(REF, 0, {})).toBeNull();
    expect(l.look()).toEqual({ every: LOOK_ON_MIN, ref: REF });
    expect(l.look()).toEqual({ every: LOOK_ON_MIN });
    const opened = tab.ask({ do: "open", url: "u" }, 1_000);
    expect(await l.next(REF, 0, {})).toEqual({ n: 1, do: "open", url: "u" });
    // A second post is held for the next order, and a third is refused while it is.
    const held = l.next(REF, 1, { opened: true })!;
    expect(l.next(REF, 1, { opened: false })).toBeNull();
    expect(await opened).toEqual({ said: { opened: true } });
    const ended = l.end(tab);
    expect(await held).toEqual({ n: 2, do: "close" });
    const last = l.next(REF, 2, { closed: true })!;
    expect(await ended).toBe(true);
    expect(await last).toEqual({ n: 0, do: "close" });
    expect(l.next(REF, 2, {})).toBeNull();
  });

  it("withdraws an order nobody fetched, and says whether one was fetched", async () => {
    const l = new PageLine(() => true, Date.now, () => REF);
    const tab = l.offer();
    l.look();
    expect(await tab.ask({ do: "wait" }, 5)).toEqual({ said: null, handed: false });
    const second = tab.ask({ do: "close" }, 40);
    expect(await l.next(REF, 0, {})).toEqual({ n: 2, do: "close" });
    expect(await second).toEqual({ said: null, handed: true });
  });

  it("counts the extension as gone after two missed looks", () => {
    let now = 0;
    let on = true;
    const l = new PageLine(() => on, () => now);
    l.look();
    now = 60_000;
    expect(l.present).toBe(true);
    now = 80_000;
    expect(l.present).toBe(false);
    on = false;
    expect(l.look().every).toBe(LOOK_OFF_MIN);
    now += 600_000;
    expect(l.present).toBe(true);
  });
});

describe("the route", () => {
  const app = Fastify();
  const l = new PageLine(() => true, Date.now, () => REF);
  // A computer that is one person's.
  registerPageRoute(app, l, { others: async () => false });
  const post = (payload: object, headers: Record<string, string> = {}, remoteAddress = "127.0.0.1") => app.inject({ method: "POST", url: PAGE_PATH, headers: { origin: HANDOFF_ORIGIN, "content-type": "application/json", ...headers }, payload, remoteAddress });

  it("serves only this extension on this computer", async () => {
    expect((await post({ look: true })).json()).toEqual({ every: LOOK_ON_MIN });
    for (const origin of ["https://gemini.google.com", "chrome-extension://abcdefghijklmnopabcdefghijklmnop", "null", ""]) expect((await post({ look: true }, { origin })).statusCode).toBe(403);
    expect((await post({ look: true }, {}, "100.64.0.9")).statusCode).toBe(403);
    expect((await post({ look: true })).headers).not.toHaveProperty("access-control-allow-origin");
  });

  it("gives a sign-in code for the owner's page only to a program of this account, on this computer", async () => {
    const served = Fastify();
    let listing = (_port: string, _own: number) => "";
    let codes = 0;
    registerPageRoute(served, new PageLine(() => true), { platform: "darwin", uid: 501, others: async () => true, run: async (_file, args) => listing(args.find((a) => a.startsWith("-iTCP@"))!.split(":")[1]!, port) }, () => `code-${++codes}`);
    await served.listen({ host: "127.0.0.1", port: 0 });
    const port = (served.server.address() as { port: number }).port;
    const press = async (headers: Record<string, string> = {}) => {
      const r = await fetch(`http://127.0.0.1:${port}${PAGE_PATH}`, { method: "POST", headers: { origin: HANDOFF_ORIGIN, "content-type": "application/json", ...headers }, body: JSON.stringify({ page: true }) });
      return r.status === 200 ? await r.json() : r.status;
    };
    try {
      expect(await press()).toEqual({});
      listing = (theirs, own) => `p1\nn127.0.0.1:${theirs}->127.0.0.1:${own}\n`;
      expect(await press({ origin: `http://127.0.0.1:${port}` })).toBe(403);
      expect([200, 403]).toContain(await press({ "x-forwarded-for": "100.64.0.9" }).then((r) => (JSON.stringify(r).includes("code") ? "a code" : typeof r === "number" ? r : 200)));
      expect(codes).toBe(0);
      expect(await press()).toEqual({ code: "code-1" });
    } finally {
      await served.close();
    }
    // Without the means to make one, none.
    expect((await post({ page: true })).json()).toEqual({});
  });

  it("gives a waiting turn's reference only to this account's own connection", async () => {
    const real = new PageLine(() => true, Date.now, () => REF);
    const served = Fastify();
    // A shared Mac. What `lsof` lists for this account of the connection asked about: nothing, where it is another account's.
    let asked = 0;
    let listing: (args: string[]) => Promise<string> = async () => "";
    registerPageRoute(served, real, { platform: "darwin", uid: 501, others: async () => true, run: (_file, args) => (asked++, listing(args)) });
    await served.listen({ host: "127.0.0.1", port: 0 });
    const port = (served.server.address() as { port: number }).port;
    const look = async () => (await fetch(`http://127.0.0.1:${port}${PAGE_PATH}`, { method: "POST", headers: { origin: HANDOFF_ORIGIN, "content-type": "application/json" }, body: JSON.stringify({ look: true }) })).json();
    try {
      // Nothing waits: nobody is asked about.
      expect(await look()).toEqual({ every: LOOK_ON_MIN });
      expect(asked).toBe(0);
      const tab = real.offer();
      // Another account's: the system lists nothing for this one.
      expect(await look()).toEqual({ every: LOOK_ON_MIN });
      expect(asked).toBe(1);
      listing = async () => Promise.reject(new Error("no answer"));
      expect(await look()).toEqual({ every: LOOK_ON_MIN });
      expect(tab.taken).toBe(false);
      listing = async (args) => {
        const theirs = args.find((a) => a.startsWith("-iTCP@"))!.split(":")[1];
        return `p1\nn127.0.0.1:${theirs}->127.0.0.1:${port}\n`;
      };
      expect(await look()).toEqual({ every: LOOK_ON_MIN, ref: REF });
      expect(await look()).toEqual({ every: LOOK_ON_MIN });
    } finally {
      await served.close();
    }
  });

  it("does not take another account's look for the extension", async () => {
    const quiet = new PageLine(() => true, Date.now, () => REF);
    quiet.offer();
    expect(quiet.pace()).toEqual({ every: LOOK_ON_MIN });
    expect(quiet.present).toBe(false);
    expect(quiet.waiting).toBe(true);
  });

  it("refuses a post without a running turn's reference, in the same words whatever is wrong", async () => {
    l.offer();
    for (const body of [{ ref: REF, n: 0, said: {} }, { ref: "x", n: 0, said: {} }, { ref: REF, said: {} }, { ref: REF, n: 0 }, {}]) {
      const got = await post(body);
      expect([got.statusCode, got.body]).toEqual([404, '{"error":"no_such_turn"}']);
    }
  });
});

describe("what it takes", () => {
  const ask = (over: Partial<SeatTurnRequest> = {}): SeatTurnRequest => ({ site: SITE, mode: "chat", input: INPUT, ...over });
  it("takes only the plain request, on a site config names", () => {
    expect(pageTakes(ask(), [SITE])).toBe(true);
    expect(pageTakes(ask({ chat: "ordinary" }), [SITE])).toBe(true);
    // A named model is looked for on the page's button ("a named model", below).
    for (const over of [{ modelLabel: "All-around help" }, { model: "x/y" }, { modelLabel: "All-around help", effort: "High" }]) expect(pageTakes(ask(over), [SITE])).toBe(true);
    expect(pageTakes(ask(), [])).toBe(false);
    const others: Partial<SeatTurnRequest>[] = [{ mode: "task" }, { level: 3 }, { effort: "High" }, { tools: ["Canvas"] }, { links: true }, { long: true }, { acting: true }, { input: [{ role: "user", content: "x".repeat(GEMINI.pasteLimit + 1) }] }, { input: [] }];
    for (const over of others) expect(pageTakes(ask(over), [SITE]), JSON.stringify(over).slice(0, 60)).toBe(false);
    expect(pageTakes(ask({ files: [{}] as unknown as SeatTurnRequest["files"] }), [SITE])).toBe(false);
  });

  it("is off by default, and the config knows the three AI sites alone", () => {
    expect(seatsSchema.parse({}).page_driver).toEqual([]);
    expect(seatsSchema.parse({ page_driver: [SITE] }).page_driver).toEqual([SITE]);
    expect(seatsSchema.safeParse({ page_driver: ["example.com"] }).success).toBe(false);
  });

  it("holds the recipe to the site's own measured rules", () => {
    const page = recipeOf(GEMINI);
    // The words for a temporary chat are the site rule's own.
    expect(new Function("document", `return ${GEMINI.temporary.on}`)({ body: { innerText: `x ${TEMPORARY_ON} y` } })).toBe(true);
    // The bar that ends a reply is the one the site's `streaming` rule asks for.
    expect(GEMINI.streaming).toContain(page.bar);
    expect(page).toMatchObject({ home: "/app", box: GEMINI.box, reply: GEMINI.reply, known: ["Open input menu", "Dictate", "Chat", "Task"], otherModes: ["Task"] });
    expect(JSON.parse(JSON.stringify(page))).toEqual(page);
  });

  it("takes the site's own heading off the reply, however it was drawn, and nothing else", () => {
    for (const lead of ["Gemini said", "## Gemini said", "**Gemini said**"]) expect(withoutLead(GEMINI, `${lead}\n\n## One`)).toBe("## One");
    expect(withoutLead(GEMINI, "Gemini said that one is one.\n\nTwo")).toBe("Gemini said that one is one.\n\nTwo");
  });
});

describe("a turn", () => {
  it("opens a tab, turns the temporary chat on, pastes, compares, sends once, reads the reply and closes", async () => {
    const { outcome, passOn, statuses, ext, line: l } = await turn();
    expect(outcome).toMatchObject({ ok: true, page: true, text: "## One\n\n- two", label: "Hydrogen", restore: null });
    expect(passOn).toBe(false);
    expect(outcome.end).toMatchObject({ outcome: "ok", gate: "passed", replyChars: 13, replyFnv: fnv1a("## One\n\n- two"), tokens: { input: 0, output: 0, cacheRead: 0, cacheCreated: 0 }, timings: { pageDriver: 1, pageHidden: 1, pageMdHeadings: 1, pageMdLists: 1 } });
    // Names and counts the page can't choose: nothing that isn't a plain name and a whole number is kept.
    expect(Object.keys(outcome.end.timings!)).not.toContain("pageMdOdd");
    expect(Object.values(outcome.end.timings!).every(Number.isFinite)).toBe(true);
    expect(statuses).toEqual(["opened", "selected", "sent", "generating", "finished"]);
    const names = ext.names();
    expect(names.slice(0, 7)).toEqual(["open", "read", "temporary", "read", "put", "box", "send"]);
    expect(names.filter((n) => n === "send")).toHaveLength(1);
    expect(names.slice(-2)).toEqual(["reply", "close"]);
    expect(ext.did[0]).toMatchObject({ url: GEMINI.home });
    // The prompt is in one order only.
    expect(ext.did.filter((o) => JSON.stringify(o).includes("Say one."))).toHaveLength(1);
    expect(l.look()).not.toHaveProperty("ref");
  });

  it("leaves an ordinary chat as it is", async () => {
    const { outcome, ext } = await turn({}, { ordinary: true });
    expect(outcome.ok).toBe(true);
    expect(outcome.end.by).toMatchObject({ chat: "ordinary" });
    expect(ext.names()).not.toContain("temporary");
  });

  it.each<[string, Page, string]>([
    ["no window to open a tab in", { open: { opened: false } }, "the owner's Chrome is not open"],
    ["another site's page in the tab", { before: [{ gone: "away" }] }, "was not on gemini.google.com's page"],
    ["the tab closed", { before: [{ gone: "closed" }] }, "the tab opened for the turn was closed"],
    ["a sign-in control beside the box", { before: [{ ...NEW_CHAT, ask: true }] }, "a sign-in control beside its prompt box"],
    ["a dialog", { before: [{ ...NEW_CHAT, dlg: true }] }, "a dialog the turn may not accept"],
    ["a conversation", { before: [{ ...NEW_CHAT, replies: 2 }] }, "did not open on a new chat"],
    ["a draft in the box", { before: [{ ...NEW_CHAT, boxLen: 5 }] }, "prompt box was not empty"],
    ["the Task mode on", { before: [{ ...NEW_CHAT, otherMode: true }] }, "another mode than its chat"],
    ["a control it doesn't know", { before: [{ ...NEW_CHAT, other: 1 }] }, "are not the ones onebrowser knows"],
    ["no box", { before: [{ ...NEW_CHAT, box: false }] }, "did not show its prompt box"],
    ["no control for the temporary chat", { temporary: { clicked: false, found: 0, buttons: 9, unnamed: 1 } }, "temporary chat control was not found"],
    ["a temporary chat that doesn't show", { on: NEW_CHAT }, "did not show as on"],
    ["a box that wouldn't be filled", { put: { put: false } }, "could not be filled"],
    ["a box that holds something else", { box: { text: `${TEXT} and more`, send: true } }, "the box did not hold the input"],
    ["no send control", { box: { text: TEXT, send: false } }, "showed no send control"],
    ["a box changed as Send was due", { send: { pressed: false } }, "changed as Send was about to be pressed"],
  ])("ends by name before the send, for the other driver: %s", async (_what, page, words) => {
    const { outcome, passOn, ext } = await turn(page);
    expect(outcome).toMatchObject({ ok: false, placed: false });
    expect(outcome.detail).toContain(words);
    expect(outcome.detail).toMatch(/; nothing was sent$/);
    expect(passOn).toBe(true);
    if (!page.send) expect(ext.names()).not.toContain("send");
    expect(ext.names().at(-1)).toBe("close");
  });

  it("refuses with nothing sent where the extension isn't there, without waiting for it", async () => {
    const l = new PageLine(() => true);
    const { outcome, passOn } = await pageTurn({ line: l, driver: GEMINI, selection, text: TEXT, ordinary: false, deadline: Date.now() + 5_000, cancelled: () => false, onStatus: () => undefined });
    expect(outcome).toMatchObject({ ok: false, error: "unavailable", placed: false });
    expect(outcome.detail).toMatch(/^the owner's Chrome is not open.*nothing was sent$/);
    expect(passOn).toBe(true);
  });

  it("passes on what looks like a sign-in page, and doesn't call the site signed out", async () => {
    const { outcome, passOn, ext } = await turn({ before: [{ ...NEW_CHAT, box: false, ask: true }] });
    expect(outcome).toMatchObject({ ok: false, error: "failed", placed: false });
    expect(outcome.detail).toMatch(/a sign-in control and no prompt box; nothing was sent$/);
    expect(outcome.end.timings).toMatchObject({ pageSignIn: 1 });
    expect(passOn).toBe(true);
    expect(ext.names()).not.toContain("put");
  });

  it.each<[string, Page, string]>([
    ["a check", { before: [{ ...NEW_CHAT, chk: true }] }, "challenge"],
    ["a check with no box", { before: [{ ...NEW_CHAT, box: false, chk: true }] }, "challenge"],
  ])("stops the site, and gives nobody else the request: %s", async (_what, page, error) => {
    const { outcome, passOn, ext } = await turn(page);
    expect(outcome).toMatchObject({ ok: false, error, placed: false });
    expect(passOn).toBe(false);
    expect(ext.names()).not.toContain("put");
  });

  it.each<[string, Page, string, string]>([
    ["no answer to Send", { send: null }, "failed", "whether the message was sent is not known"],
    ["a page loaded anew", { after: [{ ...DONE, pressed: false }] }, "failed", "loaded anew"],
    ["the tab closed", { after: [{ gone: "closed" }] }, "failed", "the tab was closed"],
    ["a check", { after: [{ ...DONE, chk: true }] }, "challenge", "verification check"],
    ["what looks like a sign-in page", { after: [{ ...DONE, box: false, ask: true }] }, "failed", "a sign-in control and no prompt box"],
    ["a usage limit", { after: [{ ...DONE, replies: 0, bar: false, limit: true }] }, "rate_limited", "showed a usage limit"],
    ["an input still in the box", { after: [{ ...DONE, replies: 0, bar: false, boxLen: 30 }] }, "failed", "Send was not pressed again"],
    ["the site's own error", { reply: { text: "Something went wrong. Please try your request again.", counts: {}, len: 40, sum: 7 } }, "site_error", "showed its error"],
    ["an empty reply", { reply: { text: "Gemini said", counts: {}, len: 40, sum: 7 } }, "failed", "the reply was empty"],
  ])("after the send never sends again and never passes on: %s", async (_what, page, error, words) => {
    const { outcome, passOn, ext } = await turn(page);
    expect(outcome).toMatchObject({ ok: false, error, placed: true });
    expect(outcome.detail).toContain(words);
    expect(outcome.detail).not.toContain("nothing was sent");
    expect(passOn).toBe(false);
    expect(ext.names().filter((n) => n === "send")).toHaveLength(1);
  });

  it("waits while the reply still grows or shows its stop control, and ends at the deadline", async () => {
    let n = 40;
    const growing = await turn({ after: Array.from({ length: 12 }, () => ({ ...DONE, len: n++, stop: n % 2 === 0 })).concat([DONE]) });
    expect(growing.outcome.ok).toBe(true);
    expect(growing.outcome.end.timings!["pageLooks"]).toBeGreaterThanOrEqual(15);
    const late = await turn({ after: [{ ...DONE, bar: false }] }, { deadline: Date.now() + 400 });
    expect(late.outcome).toMatchObject({ ok: false, error: "timeout", detail: "the reply had not finished by the deadline", placed: true });
    expect(late.outcome.end.timings).toMatchObject({ pageLastBar: 0, pageLastReplies: 1 });
  });

  it("honours a cancel before the send, and says when the tab may still be open", async () => {
    const cancelled = await turn({ close: { closed: false } }, { cancelled: () => true });
    expect(cancelled.outcome).toMatchObject({ ok: false, error: "cancelled", placed: false, tabsLeft: 1 });
    expect(cancelled.passOn).toBe(false);
  });
});

describe("the runner's choice", () => {
  const stores: Store[] = [];
  afterEach(() => stores.splice(0).forEach((s) => s.close()));
  const NONE = { effort: null, tools: [], address: null };
  const catalog = { site: SITE, readAt: "2026-12-27T09:00:00.000Z", plan: "Pro", temporaryChat: { label: "Turn on temporary chat" }, memory: null, levels: {}, modes: [{ id: "chat", label: "Chat", via: ["Chat"], ...NONE, models: [{ label: "All-around help", path: [], names: "3.8 Flash", openrouter: null, state: null }] }] };
  type Models = { label: string; names: string }[];
  function harness(page: Page, opts: { on?: boolean; least?: number; daily?: number; there?: boolean; elsewhere?: boolean; queued?: boolean; models?: Models; efforts?: string[] } = {}) {
    const store = new Store(":memory:");
    stores.push(store);
    store.putSeatCatalog({ site: SITE, readAt: catalog.readAt, catalog: { ...catalog, modes: catalog.modes.map((m) => ({ ...m, ...(opts.models ? { models: opts.models.map((o) => ({ ...o, path: [], openrouter: null, state: null })) } : {}), ...(opts.efforts ? { effort: { control: "slider", values: opts.efforts, current: null } } : {}) })) } as never, dropped: { modes: 0, models: 0, effort: 0, tools: 0, plan: 0, temporaryChat: 0 }, check: { box: true, send: true, modelButton: true, temporaryOn: false } });
    const events: { type: string; msg: string }[] = [];
    const ended: string[] = [];
    let claude = 0;
    let cleared = 0;
    // Claude's stand-in: says it is out of allowance or nothing at all, and ends.
    let says = "";
    const l = new PageLine(() => true);
    if (opts.there !== false) l.look();
    const ext = opts.there === false ? { did: [] as PageOrder[], names: () => [] as string[] } : extension(l, page);
    const runner = new SeatRunner({
      store,
      config: () => seatsSchema.parse({ page_driver: opts.on === false ? [] : [SITE], daily_turns: opts.daily ?? 30 }),
      exclusive: (job) => job(browseSchema.parse({ devices: ["0b5e0000-0000-4000-8000-00000000b001"], binary: "claude", effort: Object.fromEntries([1, 2, 3, 4, 5].map((n) => [n, { model: "claude-sonnet-5-5" }])) })),
      makeRunning: () => false,
      ...(opts.elsewhere ? { elsewhere: () => true } : {}),
      ...(opts.queued ? { queued: () => true } : {}),
      pasteboard: { available: () => true, set: async () => true, clear: async () => void cleared++ },
      record: (event) => events.push(event),
      ended: (request, answer) => {
        ended.push(answer.ok ? "ok" : answer.error);
        noteSeatEnding(store, (event) => events.push(event), request, answer);
      },
      noteRestore: () => undefined,
      putBackRetry: false,
      leastMs: () => opts.least ?? 10,
      pageLine: l,
      pageHurry: HURRY,
      spawn: () => {
        claude++;
        const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), pid: undefined, exitCode: null, killed: false, kill: () => true });
        setTimeout(() => {
          if (says) child.stdout.write(`${says}\n`);
          child.stdout.end();
          child.stderr.end();
          Object.assign(child, { exitCode: 1 });
          child.emit("exit", 1, null);
          child.emit("close", 1, null);
        }, 5);
        return child as unknown as ChildProcess;
      },
    });
    return { store, events, ended, runner, ext, claude: () => claude, cleared: () => cleared, say: (text: string) => void (says = text) };
  }
  const ask = (over: Partial<SeatTurnRequest> = {}): SeatTurnRequest => ({ site: SITE, mode: "chat", input: INPUT, requestId: "bw-1", acceptSiteSearch: true, ...over });
  const row = (store: Store) => store.seatTurns();

  it("answers in the contract's shape, with one row that carries its mark and no token of Claude's", async () => {
    const h = harness({});
    const answer = await h.runner.turn(ask());
    expect(answer).toMatchObject({ ok: true, response: { text: "## One\n\n- two", finish: "stop", by: { site: SITE, mode: "chat", chat: "temporary", label: "Hydrogen", driver: "code", tools: [], memory: null }, reply: { chars: 13, from: "rendered" }, artifacts: [] }, input: { chars: TEXT.replace(/\n+/g, "\n").length } });
    expect(JSON.stringify(answer)).not.toMatch(/page(Driver|Turn|Md)/);
    expect(h.claude()).toBe(0);
    // It used no pasteboard, so it empties none.
    expect(h.cleared()).toBe(0);
    const [turnRow, ...more] = row(h.store);
    expect(more).toEqual([]);
    expect(turnRow).toMatchObject({ outcome: "ok", timings: { pageDriver: 1 }, tokens: { input: 0, output: 0, cacheRead: 0, cacheCreated: 0 } });
    expect(h.runner.turnsToday()?.count).toBe(1);
    const done = h.events.find((e) => e.type === "seat.completed")!;
    expect(done.msg).toContain("worked by the page driver with no AI model");
    // No word of the prompt, the reply or the page in the record.
    for (const text of [JSON.stringify(turnRow), ...h.events.map((e) => e.msg)]) expect(text).not.toMatch(/Say one|two|Answer in/);
  });

  it("hands on to Claude's driver what it could not begin, says so, and counts one turn", async () => {
    const h = harness({ before: [{ ...NEW_CHAT, dlg: true }] });
    await h.runner.turn(ask());
    expect(h.claude()).toBeGreaterThan(0);
    const passed = h.events.filter((e) => e.type === "seat.page_passed");
    expect(passed).toHaveLength(1);
    expect(passed[0]!.msg).toContain("a dialog the turn may not accept; nothing was sent; Claude's driver takes the turn");
    expect(row(h.store)).toHaveLength(1);
    expect(row(h.store)[0]).toMatchObject({ timings: { pageDriver: 0 } });
    expect(h.ext.names()).not.toContain("send");
  });

  it.each<[string, Page]>([
    ["after the send", { send: null }],
    ["at a check", { before: [{ ...NEW_CHAT, chk: true }] }],
  ])("starts nothing else %s", async (_when, page) => {
    const h = harness(page);
    expect((await h.runner.turn(ask())).ok).toBe(false);
    expect(h.claude()).toBe(0);
    expect(h.events.map((e) => e.type)).not.toContain("seat.page_passed");
  });

  it("leaves every other request to Claude's driver, and all of them while it is switched off", async () => {
    for (const [opts, over] of [[{ on: false }, {}], [{}, { links: true }]] as const) {
      const h = harness({}, opts);
      await h.runner.turn(ask(over));
      expect(h.claude()).toBeGreaterThan(0);
      expect(h.ext.did).toEqual([]);
    }
  });

  it("leaves a turn to Claude's driver while something on the site is owed, which only that one puts back", async () => {
    const h = harness({});
    h.store.oweSeatRestore(SITE, "3.8 Flash", 1);
    await h.runner.turn(ask());
    expect(h.claude()).toBeGreaterThan(0);
    expect(h.ext.did).toEqual([]);
  });

  it("works while Claude's allowance is spent, and leaves that state as it was", async () => {
    const h = harness({});
    h.say(JSON.stringify({ type: "result", subtype: "success", is_error: true, api_error_status: 429, result: "You've hit your session limit · resets 11:59pm (UTC)", usage: {} }));
    await h.runner.turn(ask({ links: true }));
    const state = h.runner.driverState();
    expect(state).toMatchObject({ ok: false });
    const claude = h.claude();
    expect((await h.runner.turn(ask())).ok).toBe(true);
    expect(h.runner.driverState()).toEqual(state);
    // What it can't do is refused as before, and what it could not begin is its own ending: Claude is not started.
    expect(await h.runner.turn(ask({ links: true }))).toMatchObject({ ok: false, turnId: null, error: "unavailable" });
    expect(h.claude()).toBe(claude);
  });

  it("keeps the day's count, and refuses a second turn while one runs", async () => {
    const h = harness({}, { daily: 1 });
    const first = h.runner.turn(ask());
    expect(await h.runner.turn(ask())).toMatchObject({ ok: false, error: "rate_limited", detail: "a seat turn is already running" });
    expect((await first).ok).toBe(true);
    await vi.waitFor(() => expect(h.runner.busy).toBe(false));
    expect(await h.runner.turn(ask())).toMatchObject({ ok: false, error: "rate_limited", detail: "the day's seat budget is spent" });
  });

  const SPENT = JSON.stringify({ type: "result", subtype: "success", is_error: true, api_error_status: 429, result: "You've hit your session limit · resets 11:59pm (UTC)", usage: {} });
  const CODE = { ok: false, error: "unavailable", kind: "code", sent: false };

  describe("a request that only the code may work", () => {
    it("is worked while Claude's allowance is spent, and says who worked it", async () => {
      const h = harness({});
      h.say(SPENT);
      await h.runner.turn(ask({ links: true }));
      const claude = h.claude();
      expect(h.runner.driverState()).toMatchObject({ ok: false });
      expect(await h.runner.turn(ask({ driver: "code" }))).toMatchObject({ ok: true, response: { by: { driver: "code", label: "Hydrogen" } } });
      expect(h.claude()).toBe(claude);
    });

    it.each<[string, Parameters<typeof harness>[1], Partial<SeatTurnRequest>]>([
      ["the switch off", { on: false }, {}],
      ["no extension", { there: false }, {}],
      ["the day's count spent", { daily: 0 }, {}],
      ["the site another computer's", { elsewhere: true }, {}],
      ["the browser held by a reading or a browse call", { queued: true }, {}],
      ["too little time", { least: 60_000 }, { deadlineMs: Date.now() + 5_000 }],
      ["another site", {}, { site: "claude.ai" }],
      ["another mode", {}, { mode: "task" }],
      ["a tool", {}, { tools: ["Canvas"] }],
      ["a file", {}, { files: [{ n: 1, kind: "text", mime: "text/plain", bytes: 1, sha256: "0".repeat(64), name: "a.txt", path: "a" }] }],
      ["a level", {}, { level: 3 }],
      ["an effort alone", {}, { effort: "High" }],
      ["links", {}, { links: true }],
      ["a long run", {}, { long: true }],
      ["a check", {}, { site: "", mode: "", input: [], check: { run: "abc" } }],
      ["acting", {}, { acting: true }],
      ["a text over one paste", {}, { input: [{ role: "user", content: "x".repeat(GEMINI.pasteLimit + 1) }] }],
    ])("is refused before anything opens, and Claude is not started: %s", async (_what, opts, over) => {
      const h = harness({}, opts);
      const answer = await h.runner.turn(ask({ driver: "code", ...over }));
      expect(answer).toMatchObject({ ...CODE, turnId: null });
      expect(answer).toMatchObject({ message: expect.stringMatching(/nothing was sent\. Another seat can take it at once\.$/) });
      expect(answer).not.toHaveProperty("retry");
      expect(h.ext.did).toEqual([]);
      expect(h.claude()).toBe(0);
    });

    it("is refused while the site is stopped here, and the heartbeat's word goes with it", async () => {
      for (const kind of ["challenge", "signed_out", "allowance"] as const) {
        const h = harness({});
        expect(h.runner.codeOk(SITE)).toBe(true);
        h.store.holdSeatSite(SITE, kind, kind === "challenge" ? null : new Date(Date.now() + 60_000));
        expect(h.runner.codeOk(SITE)).toBe(false);
        expect(await h.runner.turn(ask({ driver: "code" }))).toMatchObject({ ...CODE, turnId: null });
        expect(h.ext.did).toEqual([]);
        // One without the field is worked as before.
        expect((await h.runner.turn(ask())).ok).toBe(true);
      }
      for (const opts of [{ on: false }, { there: false }, { elsewhere: true }, { daily: 0 }]) expect(harness({}, opts).runner.codeOk(SITE), JSON.stringify(opts)).toBe(false);
      // What it takes is said also where it is switched off.
      expect(codeHeartbeat(harness({}, { on: false }).runner, true)).toEqual(Object.fromEntries(PAGE_SITES.map((site) => [site, { ok: false, modes: ["chat"], maxChars: SITE_DRIVERS[site].pasteLimit, named: site !== "chatgpt.com" }])));
      expect(codeHeartbeat(harness({}).runner, true)[SITE]!.ok).toBe(true);
      expect(codeHeartbeat(harness({}).runner, false)[SITE]!.ok).toBe(false);
    });

    it("never waits for the runner, though it came over the bridge, and is refused while something on the site is owed", async () => {
      const busy = harness({});
      const first = busy.runner.turn(ask());
      const asked = busy.runner.turn(ask({ driver: "code", fromBridge: true }));
      expect(await Promise.race([asked, first.then(() => "waited")])).toMatchObject(CODE);
      expect((await first).ok).toBe(true);
      const owed = harness({});
      owed.store.oweSeatRestore(SITE, "3.8 Flash", 1);
      expect(owed.runner.codeOk(SITE)).toBe(false);
      expect(await owed.runner.turn(ask({ driver: "code" }))).toMatchObject(CODE);
      expect(owed.claude()).toBe(0);
    });

    it.each<[string, Page, string]>([
      ["a dialog", { before: [{ ...NEW_CHAT, dlg: true }] }, "failed"],
      ["a check, which still holds the site", { before: [{ ...NEW_CHAT, chk: true }] }, "challenge"],
      ["no tab", { open: null }, "unavailable"],
      ["another text in the box", { box: { text: "else", send: true } }, "input_mismatch"],
    ])("ends before the send as one answer, without Claude: %s", async (_what, page, own) => {
      const h = harness(page);
      expect(await h.runner.turn(ask({ driver: "code" }))).toMatchObject(CODE);
      // What is kept of the ending is the ending's own: a check stops the site as always.
      expect(h.ended).toEqual([own]);
      expect(h.store.seatSiteHolds().map((held) => held.kind)).toEqual(own === "challenge" ? ["challenge"] : []);
      expect(h.ext.names()).not.toContain("send");
      expect(h.claude()).toBe(0);
      expect(h.events.map((e) => e.type)).not.toContain("seat.page_passed");
    });

    it("keeps no place in a group, so a refusal or an ending before the send leaves Google free for the rest of it", async () => {
      for (const [page, opts, ok] of [[{}, { on: false }, false], [{ before: [{ ...NEW_CHAT, dlg: true }] }, {}, false], [{}, {}, true]] as const) {
        const h = harness(page as Page, opts);
        expect((await h.runner.turn(ask({ driver: "code", group: "council-1" }))).ok).toBe(ok);
        expect(h.store.placementGroup("council-1")).toEqual([]);
        expect(h.store.placementConflict("council-1", "next", "google", "google-ai-pro", new Date(0))).toBe(false);
      }
    });

    it("keeps the usual error once Send was pressed, and a cancel", async () => {
      const h = harness({ send: null });
      const answer = await h.runner.turn(ask({ driver: "code" }));
      expect(answer).toMatchObject({ ok: false, error: "failed", sent: true });
      expect(answer).not.toMatchObject({ kind: "code" });
      expect(h.claude()).toBe(0);
      expect(await harness({}).runner.turn(ask({ driver: "code", cancelled: () => true }))).toMatchObject({ ok: false, error: "cancelled" });
    });
  });

  describe("a named model", () => {
    const MODELS: Models = [{ label: "Quick answers", names: "4 Hydrogen" }, { label: "Code & analysis", names: "Carbon" }];
    it.each<[string, Page, Partial<SeatTurnRequest>, Parameters<typeof harness>[1]]>([
      ["by its name", {}, { modelLabel: "Quick answers" }, { models: MODELS }],
      ["with an effort the button shows", { on: { ...NEW_CHAT, temp: true, model: "Hydrogen High" } }, { modelLabel: "Quick answers", effort: "High" }, { models: MODELS, efforts: ["Low", "High"] }],
      // The button as gemini's own record has it, 25 to 27 December.
      ["by the label the button showed in the record", { on: { ...NEW_CHAT, temp: true, model: "Everyday help Low" } }, { modelLabel: "Everyday help", effort: "Low" }, { models: [...MODELS, { label: "Everyday help", names: "4 Neon" }], efforts: ["Low", "High"] }],
      ["with the page on some effort and none asked for", { on: { ...NEW_CHAT, temp: true, model: "Hydrogen High" } }, { modelLabel: "Quick answers" }, { models: MODELS, efforts: ["Low", "High"] }],
    ])("is worked where the button already shows it: %s", async (_what, page, over, opts) => {
      const h = harness(page, opts);
      expect(await h.runner.turn(ask(over))).toMatchObject({ ok: true, response: { by: { driver: "code", modelLabel: over.modelLabel } } });
      expect(h.claude()).toBe(0);
      expect(row(h.store)[0]).toMatchObject({ timings: { pageNamed: 1 } });
    });

    const NOT: [string, string, Partial<SeatTurnRequest>, Models, string[]?][] = [
      ["another model", "Hydrogen", { modelLabel: "Code & analysis" }, MODELS],
      ["two models that go by the same name", "Hydrogen", { modelLabel: "Quick answers" }, [...MODELS, { label: "Everyday help", names: "4 Hydrogen" }]],
      ["a name that only begins the same", "Hydrogen Pro", { modelLabel: "Quick answers" }, [...MODELS, { label: "Deeper analysis", names: "4 Hydrogen Pro" }]],
      ["a word the catalog does not know", "Hydrogen Nano", { modelLabel: "Quick answers" }, MODELS],
      ["an effort the button does not show", "Hydrogen", { modelLabel: "Quick answers", effort: "High" }, MODELS, ["Low", "High"]],
      ["another effort", "Hydrogen Low", { modelLabel: "Quick answers", effort: "High" }, MODELS, ["Low", "High"]],
    ];
    it.each(NOT)("is not typed where it can't be matched for certain: %s", async (_what, model, over, models, efforts) => {
      const page = { on: { ...NEW_CHAT, temp: true, model } };
      const opts = { models, ...(efforts ? { efforts } : {}) };
      // Without the field it goes to Claude's driver.
      const h = harness(page, opts);
      await h.runner.turn(ask(over));
      expect(h.claude()).toBeGreaterThan(0);
      expect(h.ext.names()).toEqual(["open", "read", "temporary", "read", "close"]);
      expect(h.events.find((e) => e.type === "seat.page_passed")!.msg).not.toContain(model);
      // With it, it is refused.
      const code = harness(page, opts);
      expect(await code.runner.turn(ask({ ...over, driver: "code" }))).toMatchObject(CODE);
      expect(code.claude()).toBe(0);
      expect(code.ext.names()).not.toContain("put");
    });

    it("is refused as before while Claude's allowance is spent and the button shows another", async () => {
      const h = harness({}, { models: MODELS });
      h.say(SPENT);
      await h.runner.turn(ask({ links: true }));
      expect(await h.runner.turn(ask({ modelLabel: "Code & analysis" }))).toMatchObject({ ok: false, error: "unavailable", kind: "driver", sent: false });
      expect(h.ext.names()).not.toContain("put");
    });

    it("a model the catalog doesn't hold is refused before anything opens", async () => {
      const h = harness({}, { models: MODELS });
      expect(await h.runner.turn(ask({ modelLabel: "None such", driver: "code" }))).toMatchObject({ ...CODE, turnId: null });
      expect(h.ext.did).toEqual([]);
    });
  });

  it("keeps a finished reply whose page shows no model button any more, with the name it showed just before the send", async () => {
    const h = harness({ reply: { text: "Gemini said\n\nOne", counts: {}, len: 40, sum: 7, model: " ", images: 0, documents: 0 } });
    expect(await h.runner.turn(ask())).toMatchObject({ ok: true, response: { text: "One", by: { label: "Hydrogen" } } });
    expect(row(h.store)[0]).toMatchObject({ timings: { pageLabelAtSend: 1 } });
  });
});

describe("the sites that mark no finished reply", () => {
  const on = (site: "chatgpt.com" | "claude.ai", page: Page, over: Partial<Parameters<typeof pageTurn>[0]> = {}) =>
    turn({ reply: { text: "done", counts: {}, len: 40, sum: 7, model: "Medium" }, ...page }, { driver: SITE_DRIVERS[site], selection: { by: { site, mode: "chat", tools: [] }, tools: [] } as never, ...over });

  it("chatgpt.com: ended by the stop control going and the text standing still for longer", async () => {
    const running = { ...DONE, bar: false, stop: true, len: 4 };
    const still = { ...DONE, bar: false };
    const { outcome } = await on("chatgpt.com", { after: [running, still] });
    expect(outcome).toMatchObject({ ok: true, text: "done", end: { timings: { pageStopLast: 1, pageLooks: 6 } } });
    // The stop control never seen: longer still.
    expect((await on("chatgpt.com", { after: [still] })).outcome).toMatchObject({ ok: true, end: { timings: { pageLooks: 15 } } });
  });

  it("claude.ai: ended by the site's own mark, whatever stands still before it", async () => {
    const writing = { ...DONE, bar: false, writing: true };
    const { outcome } = await on("claude.ai", { after: [writing, writing, writing, writing, writing, { ...DONE, bar: false, writing: false }] });
    expect(outcome).toMatchObject({ ok: true, end: { timings: { pageLooks: 8 } } });
  });

  it("another product, or a control it doesn't know, ends the try before anything is typed, with the control's label for the event", async () => {
    const codex = await on("chatgpt.com", { before: [{ ...NEW_CHAT, product: false }] });
    expect(codex).toMatchObject({ passOn: true, outcome: { ok: false } });
    const tool = await on("chatgpt.com", { before: [{ ...NEW_CHAT, other: 1, others: ["Deep research, on", "<b>"] }] });
    expect(tool).toMatchObject({ passOn: true, unknown: ["Deep research, on"], outcome: { ok: false } });
    for (const t of [codex, tool]) expect(t.ext.names()).not.toContain("put");
  });

  it("chatgpt.com: a picture alone is a reply, counted and said not to have been brought back", async () => {
    const drawn = { ...DONE, bar: false, replies: 0, len: 0, sum: 1, pics: 1 };
    const { outcome } = await on("chatgpt.com", { after: [{ ...drawn, pics: 0, stop: true }, drawn], reply: { text: "", counts: {}, len: 0, sum: 1, model: "Medium", images: 1, documents: 0 } });
    expect(outcome).toMatchObject({ ok: true, text: "", media: { images: 1, notTaken: [{ of: "image" }] } });
  });

  it("claude.ai: its step line is left out, and its question to the owner is no answer", async () => {
    const said = (text: string) => ({ after: [{ ...DONE, bar: false }], reply: { text, counts: {}, len: 40, sum: 7, model: "Haiku 5.5", images: 0, documents: 0 } });
    expect((await on("claude.ai", said("Deciding whether to ask a clarifying question.\n\nYes."))).outcome).toMatchObject({ ok: true, text: "Yes." });
    expect(await on("claude.ai", said("Asking a question"))).toMatchObject({ passOn: false, outcome: { ok: false, error: "site_error" } });
  });

  it("chatgpt.com takes no named model, since its button names none", () => {
    const request = { site: "chatgpt.com", mode: "chat", input: [{ role: "user", content: "x" }], model: "GPT-6" } as unknown as Parameters<typeof pageWhyNot>[0];
    expect(pageWhyNot(request, ["chatgpt.com"])).toContain("doesn't name its model");
  });

  it("claude.ai's lead is left out of the reply", () => {
    expect(withoutLead(SITE_DRIVERS["claude.ai"], "## Claude responded: One\n\nOne\n\ntwo")).toBe("One\n\ntwo");
    expect(withoutLead(SITE_DRIVERS["claude.ai"], "Claude responded: One\n\nOne")).toBe("One");
  });

  describe("claude.ai's own browser control", () => {
    /** The tools menu as the page has it; `closes`: it closes as a row is clicked. */
    const menuOf = (state: { on: boolean; closes?: boolean; stuck?: boolean; gone?: boolean }) => {
      let depth = 0;
      return (order: Extract<PageOrder, { do: "menu" }>): PageSaid => {
        const items = depth ? 3 : 0;
        if (order.what === "close") depth = Math.max(0, depth - 1);
        if (order.what === "open") depth = 1;
        if (order.what === "enter" && depth > (order.at ?? 0)) depth = (order.at ?? 0) + 2;
        const row = depth === 3 && !state.gone;
        const said = { found: order.what === "open" || order.what === "enter" || (row && order.what !== "close"), on: row ? state.on : null, items: order.what === "open" ? 0 : items };
        if (row && (order.what === "on" || order.what === "off")) {
          if (!state.stuck) state.on = order.what === "on";
          if (state.closes) depth = 0;
        }
        return said;
      };
    };
    const kept = () => {
      const did: string[] = [];
      return { did, ownSwitch: { mark: async () => void did.push("mark"), clear: () => void did.push("clear") } };
    };

    it.each([false, true])("is off while the question is asked and on again after (a menu that closes: %s)", async (closes) => {
      const state = { on: true, closes };
      const k = kept();
      let atSend: boolean | null = null;
      const { outcome, ext } = await on("claude.ai", { menu: menuOf(state), sending: () => (atSend = state.on), after: [{ ...DONE, bar: false }] }, { ownSwitch: k.ownSwitch });
      expect(outcome).toMatchObject({ ok: true, end: { timings: { switched: 1, switchedBack: 1 } } });
      expect([atSend, state.on, k.did]).toEqual([false, true, ["mark", "clear"]]);
      expect(ext.names().at(-1)).toBe("close");
    });

    it("another tool or connector on there: nothing is typed, and Claude's driver judges it", async () => {
      const state = { on: true };
      const k = kept();
      const menu = menuOf(state);
      const { outcome, passOn, ext } = await on("claude.ai", { menu: (o) => ({ ...menu(o), others: o.what === "enter" ? 1 : 0 }) }, { ownSwitch: k.ownSwitch });
      expect([outcome.ok, passOn, state.on, k.did]).toEqual([false, true, true, []]);
      expect(outcome.detail).toContain("another tool or connector on");
      expect(ext.names()).not.toContain("put");
    });

    it.each([true, false])("a reply cut off by a cancel is stopped before the switch goes back on (it stops: %s)", async (stops) => {
      const state = { on: true };
      const k = kept();
      let halted = false;
      let cancelled = false;
      const writing = { ...DONE, bar: false, writing: true, stop: true };
      const reads = () => ((cancelled = true), halted && stops ? { ...writing, writing: false, stop: false } : writing);
      const { outcome, passOn, ext } = await on("claude.ai", { menu: menuOf(state), reads, halt: () => (halted = true) }, { ownSwitch: k.ownSwitch, cancelled: () => cancelled });
      expect(outcome).toMatchObject({ ok: false, error: "cancelled", end: { timings: { switchedBack: stops ? 1 : 0 } } });
      expect([halted, state.on, passOn, k.did]).toEqual([true, stops, false, stops ? ["mark", "clear"] : ["mark"]]);
      expect(ext.names().lastIndexOf("halt")).toBeGreaterThan(ext.names().indexOf("send"));
    });

    it("found off, it is left alone", async () => {
      const state = { on: false };
      const k = kept();
      const { outcome } = await on("claude.ai", { menu: menuOf(state), after: [{ ...DONE, bar: false }] }, { ownSwitch: k.ownSwitch });
      expect(outcome).toMatchObject({ ok: true, end: { timings: { switched: 0 } } });
      expect([state.on, k.did]).toEqual([false, []]);
    });

    it("not found, nothing is typed and Claude's driver may try", async () => {
      const k = kept();
      const { outcome, passOn, ext } = await on("claude.ai", { menu: menuOf({ on: true, gone: true }) }, { ownSwitch: k.ownSwitch });
      expect([outcome.ok, passOn, k.did]).toEqual([false, true, []]);
      expect(ext.names()).not.toContain("put");
    });

    it("clicked and not seen to change, nothing is sent, its mark goes only as it reads on, and is passed on then alone", async () => {
      const k = kept();
      const state = { on: true, stuck: true };
      const { outcome, passOn, ext } = await on("claude.ai", { menu: menuOf(state) }, { ownSwitch: k.ownSwitch });
      expect(outcome.ok).toBe(false);
      expect(ext.names()).not.toContain("put");
      // Read on again: nothing is owed.
      expect([k.did, passOn]).toEqual([["mark", "clear"], true]);
    });

    it("not put back, its mark stands and nobody else takes the request", async () => {
      const k = kept();
      const state = { on: true, stuck: false };
      const menu = menuOf(state);
      const { outcome, passOn } = await on("claude.ai", { menu: (o) => (o.what === "on" ? { found: true, on: false, items: 3 } : menu(o)), box: { text: "other", send: true } }, { ownSwitch: k.ownSwitch });
      expect(outcome).toMatchObject({ ok: false, end: { timings: { switched: 1, switchedBack: 0 } } });
      expect([k.did, passOn]).toEqual([["mark"], false]);
    });
  });
});
