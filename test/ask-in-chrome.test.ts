/**
 * A question answered by the ChatGPT or Gemini of the person's own Chrome (src/ask/in-chrome.ts). No browser and no program is started: the extension is a stand-in that answers
 * the page driver's orders, as in page-driver.test.ts; the runner, the store and the settings are the real ones, on files of the test's own.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerAskRoutes } from "../src/api/ask.ts";
import { AskInChrome, CHROME_DAILY } from "../src/ask/in-chrome.ts";
import { AskService } from "../src/ask/index.ts";
import { ASK_SITES, type AskSite } from "../src/ask/order.ts";
import { firstConfigText } from "../src/config/first.ts";
import { parseConfig } from "../src/config/load.ts";
import { withAskSite } from "../src/config/set-owner.ts";
import { SITE_DRIVERS } from "../src/seats/sites.ts";
import type { PageOrder, PageSaid } from "../src/seats/page-line.ts";
import { PageLine } from "../src/seats/page-line.ts";
import { SeatRunner } from "../src/seats/turn.ts";
import { Store } from "../src/store/index.ts";
import { chromeWords, whoWords } from "../src/ui/ask-view.js";

const CHROME = { id: "0123456789abcdef0123456789abcdef", version: "0.7.1" };
const PAGE = { box: true, boxLen: 0, model: "Hydrogen", form: true, other: 0, otherMode: false, temp: false, home: true, talk: false, ask: false, dlg: false, chk: false, limit: false, hidden: true, pressed: false, stop: false, replies: 0, bar: false, len: 0, sum: 0 };
const DONE = { ...PAGE, talk: true, home: false, pressed: true, replies: 1, bar: true, len: 40, sum: 7 };
const FIELD = { "chatgpt.com": "ChatGPT", "gemini.google.com": "Gemini" };

let dir: string;
let store: Store;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ask-in-chrome-"));
  store = new Store(join(dir, "s.db"));
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

function kit(on: AskSite[], page: { read?: PageSaid; after?: PageSaid; reply?: string } = {}, opts: { closed?: true; elsewhere?: true } = {}) {
  let sites = [...on];
  const line = new PageLine(() => true);
  const did: PageOrder[] = [];
  let typed = "";
  let sent = false;
  const answer = (order: PageOrder): PageSaid => {
    if (order.do === "open") return (sent = false), { opened: true };
    if (order.do === "read") return sent ? (page.after ?? DONE) : (page.read ?? PAGE);
    if (order.do === "put") return (typed = order.text), { put: true, taken: true };
    if (order.do === "box") return { text: typed, send: true };
    if (order.do === "send") return (sent = true), { pressed: true };
    if (order.do === "reply") return { text: page.reply ?? "Take a walk. [A park](https://park.example/)", counts: {}, len: DONE.len, sum: DONE.sum, model: "Hydrogen", images: 0, documents: 0 };
    return order.do === "close" ? { closed: true } : {};
  };
  const work = async (ref: string) => {
    let n = 0;
    let said: PageSaid = {};
    for (;;) {
      const order = await line.next(ref, n, said);
      if (!order || (order.do === "close" && order.n === 0)) return;
      if (order.do !== "wait") did.push(order);
      ({ n } = order);
      said = answer(order);
    }
  };
  let timer: NodeJS.Timeout | undefined;
  if (!opts.closed) {
    line.look(CHROME);
    timer = setInterval(() => { for (const ref of line.look(CHROME).refs ?? []) void work(ref); }, 3);
  }
  const accounts = { shut: vi.fn((_: string): { why: "out" | "other"; words: string } | null => null), key: () => "k".repeat(32), reads: () => false, saw: vi.fn(() => null), askNow: vi.fn() };
  const runner = new SeatRunner({ store, pageLine: line, config: () => undefined, makeRunning: () => false, exclusive: () => null, record: () => undefined } as never);
  const events: string[] = [];
  const inChrome = new AskInChrome({ config: () => ({ in_chrome: sites }), line, accounts, store, runner, elsewhere: () => opts.elsewhere === true, write: async (site, yes) => void (sites = yes ? [...sites, site] : sites.filter((s) => s !== site)), record: (event) => events.push(event.msg), hurry: 500 });
  const programs = { surfaces: () => [], heartbeat: () => ({}), hasModel: () => true, turn: vi.fn() };
  const ask = new AskService({ config: () => ({}), programs: programs as never, inChrome });
  return { ask, did, names: () => did.map((o) => o.do), typed: () => typed, accounts, events, runner, end: () => clearInterval(timer) };
}

describe("a question in the person's own Chrome", () => {
  it.each(ASK_SITES.map((s) => s.site))("is typed and sent once at %s, in an ordinary chat, and the answer comes back with its links", async (site) => {
    const k = kit([site]);
    const got = await k.ask.ask("What is near?", { here: true });
    k.end();
    expect(got).toMatchObject({ ok: true, answer: "Take a walk. [A park](https://park.example/)", links: [{ url: "https://park.example/", title: "A park" }], by: { program: site, name: FIELD[site], model: "Hydrogen" } });
    expect(k.did[0]).toMatchObject({ do: "open", url: SITE_DRIVERS[site].home });
    expect(k.names().filter((n) => n === "send")).toHaveLength(1);
    expect(k.names()).not.toContain("temporary");
    expect(k.names().at(-1)).toBe("close");
    expect(k.typed()).toContain("What is near?");
    // Counted as any turn there, by sizes alone.
    expect(store.seatTurns(5)).toMatchObject([{ site, outcome: "ok" }]);
    expect(JSON.stringify(store.seatTurns(5))).not.toContain("near");
  });

  it("goes nowhere until a site is turned on, and never for a question that wasn't typed here", async () => {
    const off = kit([]);
    expect(await off.ask.ask("x", { here: true })).toMatchObject({ ok: false, failure: "nobody_ready" });
    const on = kit(["gemini.google.com"]);
    expect(await on.ask.ask("x")).toMatchObject({ ok: false, failure: "nobody_ready" });
    expect(on.ask.status().ready).toBeNull();
    expect(on.ask.status().in_chrome).toBeUndefined();
    expect(on.ask.status({ here: true }).ready).toBe("Gemini");
    off.end();
    on.end();
    expect([...off.did, ...on.did]).toEqual([]);
  });

  it("goes to the next site where the first sent nothing, and to none once a question may have been sent", async () => {
    const both = kit(["chatgpt.com", "gemini.google.com"], { read: { ...PAGE, other: 1, others: ["Odd tool"] } });
    expect(await both.ask.ask("x", { here: true })).toMatchObject({ ok: false, failure: "nobody_ready", message: expect.stringMatching(/^ChatGPT's page wasn't as onebrowser knows it, so your question wasn't sent/), tried: [{ program: "chatgpt.com", state: "not_working" }, { program: "gemini.google.com", state: "not_working" }] });
    both.end();
    expect(both.names()).not.toContain("send");
    expect(both.events.join()).toContain("Odd tool");
    const lost = kit(["gemini.google.com"], { after: { gone: "closed" } });
    expect(await lost.ask.ask("x", { here: true })).toMatchObject({ ok: false, failure: "failed", message: "Gemini took the question and came to no answer. Ask again, or ask it another way." });
    lost.end();
  });

  it("says to sign in where the site asks for it, with the site's own page to open", async () => {
    const k = kit(["chatgpt.com"], { read: { ...PAGE, ask: true } });
    expect(await k.ask.ask("x", { here: true })).toMatchObject({ failure: "nobody_ready", message: expect.stringContaining("ChatGPT asks you to sign in"), next: { link: SITE_DRIVERS["chatgpt.com"].home } });
    k.accounts.shut.mockReturnValue({ why: "out", words: "" });
    expect(await k.ask.ask("x", { here: true })).toMatchObject({ message: expect.stringContaining("asks you to sign in") });
    // Seen signed out before: looked at again, so that a sign-in since is found.
    expect(k.accounts.askNow).toHaveBeenCalledTimes(1);
    k.end();
  });

  it("stops at a check until the person has looked, and at the day's figure", async () => {
    const k = kit(["gemini.google.com"], { read: { ...PAGE, chk: true } });
    expect(await k.ask.ask("x", { here: true })).toMatchObject({ message: expect.stringContaining("check that you're a person") });
    const opened = k.did.length;
    await k.ask.ask("x", { here: true });
    expect(k.did.length).toBe(opened);
    store.clearSeatSiteHold("gemini.google.com", "challenge");
    expect(k.ask.status({ here: true }).ready).toBe("Gemini");
    for (let i = 0; i < CHROME_DAILY; i++) store.startSeatTurn({ requestId: null, site: "chatgpt.com", mode: "chat", inputChars: 1, inputFnv: 1, method: null, pieces: null });
    expect(k.ask.status({ here: true }).in_chrome!.sites.find((s) => s.name === "Gemini")!.state).toBe("spent");
    k.end();
  });

  it("isn't asked while Chrome is closed, another computer has the account, or a turn is on the site", async () => {
    const state = (k: ReturnType<typeof kit>) => k.ask.status({ here: true }).in_chrome!.sites[1]!.state;
    expect(state(kit(["gemini.google.com"], {}, { closed: true }))).toBe("away");
    const other = kit(["gemini.google.com"], {}, { elsewhere: true });
    expect(state(other)).toBe("elsewhere");
    other.end();
    const busy = kit(["gemini.google.com"]);
    const leave = busy.runner.takeLane("gemini.google.com", Date.now() + 1_000)!;
    expect(state(busy)).toBe("busy");
    leave();
    expect(state(busy)).toBe("ready");
    busy.end();
  });
});

describe("the press", () => {
  const route = (press: boolean) => {
    const app = Fastify();
    const turnSite = vi.fn(async () => true);
    registerAskRoutes(app, { status: () => ({ ready: null, looked: [], not_asked: [], next: null }), fresh: async () => undefined, ask: vi.fn(), turnSite } as never, async () => true, async () => (press ? { ok: true, by: "here" } : { ok: false, why: "page" }));
    return { app, turnSite };
  };
  const post = (app: ReturnType<typeof Fastify>, body: object) => app.inject({ method: "POST", url: "/api/ask/in-chrome", payload: body });

  it("turns one known site on or off, and only as the person's own", async () => {
    const { app, turnSite } = route(true);
    expect((await post(app, { site: "chatgpt.com", on: true })).statusCode).toBe(200);
    expect(turnSite).toHaveBeenCalledWith("chatgpt.com", true);
    for (const body of [{ site: "claude.ai", on: true }, { site: "chatgpt.com" }, {}]) expect((await post(app, body)).statusCode).toBe(400);
    const no = route(false);
    expect((await post(no.app, { site: "chatgpt.com", on: true })).statusCode).toBe(403);
    expect(no.turnSite).not.toHaveBeenCalled();
  });

  it("writes one line of the settings, and takes it away again", () => {
    const first = firstConfigText("mac-0000");
    const file = join(dir, "profiles.yaml");
    writeFileSync(file, withAskSite(withAskSite(first, "chatgpt.com", true), "gemini.google.com", true));
    const text = readFileSync(file, "utf8");
    expect(parseConfig(text, file).ask).toMatchObject({ opencode_search: false, in_chrome: ["chatgpt.com", "gemini.google.com"] });
    expect(withAskSite(withAskSite(text, "chatgpt.com", false), "gemini.google.com", false)).not.toContain("in_chrome");
    expect(parseConfig(withAskSite("version: 1\nprofiles: [{ id: anon, class: anon, cdp_port: 7710 }]\n", "chatgpt.com", true), file).ask).toEqual({ in_chrome: ["chatgpt.com"] });
  });
});

describe("the page's words", () => {
  const site = (name: "ChatGPT" | "Gemini", state: string) => ({ site: name === "ChatGPT" ? "chatgpt.com" : "gemini.google.com", name, state, open: "https://x.example/" }) as never;
  const status = (ready: string | null, sites: never[], here = true) => ({ ready, looked: [], not_asked: [], next: null, in_chrome: { here, sites } });

  it("offers the sites where nobody else answers, and says what is on", () => {
    const none = chromeWords(status(null, [site("ChatGPT", "off"), site("Gemini", "off")]))!;
    expect(none.offer).toMatch(/^Use the ChatGPT or Gemini you're signed in to in this Chrome\./);
    expect(none.buttons.map((b) => b.text)).toEqual(["Use ChatGPT", "Use Gemini"]);
    expect(chromeWords(status("Claude Code", [site("ChatGPT", "off"), site("Gemini", "off")]))).toBeNull();
    expect(chromeWords(status(null, [site("ChatGPT", "off")], false))).toBeNull();
    const on = status("ChatGPT", [site("ChatGPT", "ready"), site("Gemini", "off")]);
    expect(chromeWords(on)).toMatchObject({ rows: [{ text: "ChatGPT is used from this computer's Chrome.", stop: "Stop using ChatGPT", open: null }], buttons: [{ text: "Use Gemini" }] });
    expect(whoWords(on)).toBe("ChatGPT answers, in a tab of this computer's Chrome.");
    expect(chromeWords(status(null, [site("ChatGPT", "signed_out")]))!.rows[0]!.open).toEqual({ url: "https://x.example/", text: "Open ChatGPT" });
  });
});
