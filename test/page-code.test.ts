/**
 * Account pages read by onebrowser's own extension, with no AI model: account.js on a page of our own in jsdom, the daemon's visit against a stand-in for the
 * extension, the figures taken by code, and the hand-over from Claude to the code page by page. Every page, figure and key here is made up.
 */
import { readFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { paymentsSchema } from "../src/config/schema.ts";
import type { BrowseOutcome, BrowseRequest } from "../src/browse/run.ts";
import { dayFrom, differing, figuresFrom, shapeOf } from "../src/payments/figures.ts";
import { AGREE, PageTrust, visitByCode, type CodeVisit } from "../src/payments/page-code.ts";
import { KEYSCAN, PageReader, readingFrom, type PageReading } from "../src/payments/pages.ts";
import { allPages } from "../src/payments/providers.ts";
import { PaygReadings } from "../src/payments/readings.ts";
import { PaygSubscriptions } from "../src/payments/subscriptions.ts";
import { PageLine, type PageOrder, type PageSaid } from "../src/seats/page-line.ts";
import { Store } from "../src/store/index.ts";

const file = (name: string) => readFileSync(new URL(`../extension/${name}`, import.meta.url), "utf8");
const page = (id: string) => allPages().find((p) => p.id === id)!;
/** In a key's shape, made up. */
const SHAPED = "sk-ant-api03-Zq8Lm2Vx9" + "ExaMplEd5Wf3Rj6Ky1Pg0Sa";

describe("account.js", () => {
  function open(body: string, url = "https://dashboard.exa.ai/billing") {
    const { window } = new JSDOM(`<!doctype html><body>${body}</body>`, { url, runScripts: "outside-only", pretendToBeVisual: true });
    const proto = window.HTMLElement.prototype;
    proto.getClientRects = () => [{}] as unknown as DOMRectList;
    Object.defineProperty(proto, "innerText", { get(this: HTMLElement) { return this.textContent; } });
    const listeners: ((order: unknown, sender: object, answer: (said: PageSaid) => void) => void)[] = [];
    Object.assign(window, { chrome: { runtime: { id: "own", onMessage: { addListener: (f: (typeof listeners)[0]) => listeners.push(f) }, sendMessage: async () => undefined } } });
    window.eval(file("account.js"));
    const tell = (order: object, sender: object = { id: "own" }) => {
      let said: PageSaid | undefined;
      for (const l of listeners) l(order, sender, (a) => (said = JSON.parse(JSON.stringify(a)) as PageSaid));
      return said;
    };
    return { window, tell, account: (what: string) => tell({ do: "account", what })! };
  }

  it("hears its own worker alone, and has no way to click, type, send or call out", () => {
    const p = open("<p>Balance $5.00</p>");
    expect(p.tell({ do: "account", what: "text" }, { id: "another" })).toBeUndefined();
    expect(p.tell({ do: "account", what: "text" }, { id: "own", tab: { id: 1 } })).toBeUndefined();
    expect(p.tell({ do: "account", what: "toString" })).toBeUndefined();
    expect(p.tell({ do: "read" })).toBeUndefined();
    expect(file("account.js").replace(/^\s*\/\/.*$/gm, "")).not.toMatch(/\.click\(|fetch\(|postMessage|addEventListener|\.value\s*=|scroll|dispatchEvent|console\.|localStorage|cookie/);
  });

  it("runs the very key scan Claude was given, and gives no text of a page it stops at", () => {
    expect(file("account.js")).toContain(KEYSCAN);
    const clean = open("<p>Balance $5.00</p>");
    expect(clean.account("text")).toEqual({ keys: 0, text: "Balance $5.00" });
    const keyed = open(`<p>Balance $5.00</p><code> ${SHAPED} </code>`);
    expect(keyed.account("text")).toEqual({ keys: 1 });
    expect(keyed.window.document.body.textContent).toBe("");
  });

  it("looks without a word of the page: a sign-in, a check, a page still loading", () => {
    expect(JSON.stringify(open("<p>Balance $5.00</p>").account("look"))).not.toMatch(/Balance|5\.00/);
    expect(open("<p>Balance</p>").account("look")).toMatchObject({ ask: false, chk: false, busy: false });
    expect(open("<button>Sign in</button>").account("look")).toMatchObject({ ask: true });
    expect(open('<iframe title="challenge"></iframe>').account("look")).toMatchObject({ chk: true });
    // A badge, or a small widget on a page with words of its own, is no check; one that fills the page is.
    const words = `<p>${"Usage and billing of this account. ".repeat(15)}</p>`;
    expect(open(`<p>Balance</p><div class="grecaptcha-badge"><iframe title="reCAPTCHA"></iframe></div>`).account("look")).toMatchObject({ chk: false });
    const beside = open(`${words}<iframe title="reCAPTCHA"></iframe>`);
    expect(beside.account("look")).toMatchObject({ chk: false });
    beside.window.document.querySelector("iframe")!.getBoundingClientRect = () => ({ width: 400, height: 580 }) as DOMRect;
    expect(beside.account("look")).toMatchObject({ chk: true });
    expect(open("<p>Credits: Loading</p>").account("look")).toMatchObject({ busy: true });
  });

  it("runs on the account pages' hosts, and the worker opens the catalog's pages alone", () => {
    const listed = JSON.parse(/const ACCOUNTS = (\[[\s\S]*?\]);/.exec(file("worker.js"))![1]!.replace(/,\s*\]/, "]")) as string[];
    expect(listed.sort()).toEqual([...new Set(allPages().map((p) => p.url))].sort());
    const { matches } = (JSON.parse(file("manifest.json")) as { content_scripts: { js: string[]; matches: string[] }[] }).content_scripts.find((c) => c.js.includes("account.js"))!;
    for (const p of allPages()) expect(matches.some((m) => p.url.startsWith(m.replace("*", ""))), p.url).toBe(true);
    for (const m of matches) expect(allPages().some((p) => new URL(p.url).hostname === m.split("/")[2]), m).toBe(true);
  });
});

/** A stand-in for the extension: `answer` says what each order gives; null: it goes silent. */
function extension(line: PageLine, answer: (order: PageOrder) => PageSaid | null) {
  const did: string[] = [];
  void (async () => {
    let ref: string | undefined;
    for (let i = 0; i < 400 && !ref; i++) {
      ({ ref } = line.look());
      if (!ref) await new Promise((done) => setTimeout(done, 2));
    }
    let n = 0;
    let said: PageSaid = {};
    while (ref) {
      const order = await line.next(ref, n, said);
      if (!order || (order.do === "close" && order.n === 0)) return;
      if (order.do !== "wait") did.push(order.do === "account" ? order.what : order.do);
      const got = order.do === "open" ? (answer(order) ?? null) : order.do === "close" ? { closed: true } : answer(order);
      if (got === null) return;
      ({ n } = order);
      said = got;
    }
  })();
  return did;
}
const LOOK = { len: 30, sum: 5, busy: false, ask: false, chk: false };

describe("the visit", () => {
  const visit = async (look: PageSaid | PageSaid[], text: PageSaid = { keys: 0, text: "Balance $5.00" }, open: PageSaid = { opened: true }) => {
    const line = new PageLine(() => true);
    line.look();
    const looks = Array.isArray(look) ? [...look] : [look];
    const did = extension(line, (o) => (o.do === "open" ? open : o.do === "account" && o.what === "look" ? (looks.length > 1 ? looks.shift()! : looks[0]!) : text));
    return { got: await visitByCode(line, "https://dashboard.exa.ai/billing", 200), did };
  };

  it("takes the text once the page stands still, and closes the tab", async () => {
    const { got, did } = await visit([{ gone: "loading" }, { ...LOOK, len: 3, sum: 1 }, LOOK]);
    expect(got).toMatchObject({ code: "text", text: "Balance $5.00" });
    expect(did.filter((d) => d !== "look")).toEqual(["open", "text", "close"]);
    expect(did.filter((d) => d === "look").length).toBeGreaterThanOrEqual(6);
  });

  it("goes on where a check was there for a moment only", async () => {
    expect((await visit([{ ...LOOK, chk: true }, { ...LOOK, chk: true }, LOOK])).got).toMatchObject({ code: "text" });
  });

  it.each<[string, PageSaid, PageSaid | undefined, string]>([
    ["a check", { ...LOOK, chk: true }, undefined, "challenge"],
    ["a sign-in page", { ...LOOK, ask: true }, undefined, "signed_out"],
    ["another address", { gone: "away" }, undefined, "redirected"],
    ["a key by the page's scan", LOOK, { keys: 2 }, "key_on_page"],
    ["a key by the daemon's scan", LOOK, { keys: 0, text: `x ${SHAPED}` }, "key_on_page"],
    ["an answer of another shape", LOOK, { text: "x" }, "failed"],
  ])("ends at %s, and says no word of the page", async (_what, look, text, code) => {
    const { got, did } = await visit(look, text);
    expect(got).toMatchObject({ code });
    expect(JSON.stringify(got)).not.toContain(SHAPED);
    expect(did.at(-1)).toBe("close");
  });

  it("is absent where the extension isn't there, or is one that doesn't know the page", async () => {
    expect(await visitByCode(new PageLine(() => true), "https://dashboard.exa.ai/billing", 200)).toMatchObject({ code: "absent" });
    expect((await visit(LOOK, undefined, { opened: false })).got).toMatchObject({ code: "absent" });
  });
});

describe("the figures", () => {
  const TODAY = "2026-12-30";
  const of = (id: string, text: string) => {
    const { code: _code, ...figures } = figuresFrom(text, page(id), TODAY);
    return figures;
  };

  it.each<[string, string, Record<string, unknown>]>([
    ["exa:billing", "Billing\nCurrent balance\n$28.90\nAdd credits", { balanceUsd: 28.9 }],
    ["fal:billing", "Credits: $0.00, out of credits\nCurrent balance\n$0.00", { balanceUsd: 0 }],
    ["anthropic:console-billing", "Credit balance\nUS$4.97\nAuto reload\nReload when balance is below $5.00", { balanceUsd: 4.97 }],
    // The amount on its own line above its label, as cards write it.
    ["openai:platform-billing", "Pay as you go\n$12.30\nAPI credit balance\nAuto recharge is off", { balanceUsd: 12.3 }],
    ["openai:chatgpt-billing", "Billing\nChatGPT Plus\nYour plan renews on Jan 16, 2027\nUpgrade to ChatGPT Pro", { plan: "ChatGPT Plus", renewsOn: "2027-01-16" }],
    ["openai:chatgpt-usage", "Usage\n5-hour limit\n98%\nremaining\nResets 2:31 AM\nWeekly limit\n10% used\nResets Jan 3 at 7:42 AM\nCredits remaining\n53\n2 resets available", {
      usage: [{ window: "5-hour limit", percent: 98, basis: "left", resets: "Resets 2:31 AM" }, { window: "Weekly limit", percent: 10, basis: "used", resets: "Resets Jan 3 at 7:42 AM" }],
      extras: { resetsBanked: 2, credits: 53, creditsUnit: "credits" },
    }],
    ["google:gemini-usage", "Usage limits\nPro\nCurrent usage\n0% used\nResets at 8:23 PM\nWeekly limit\n1% used\nResets Dec 31 at 6:23 AM\nExtra usage\nOff", {
      usage: [{ window: "Current usage", percent: 0, basis: "used", resets: "Resets at 8:23 PM" }, { window: "Weekly limit", percent: 1, basis: "used", resets: "Resets Dec 31 at 6:23 AM" }],
      extras: { creditsOn: false },
    }],
    ["nous:billing", "$40.25\nCycle ends Dec 20, 2026\nTop-up credits\t$40.25\tPurchased credits\tDoes not expire\nSubscription credits\t$0.00\t$20.00 provided this period\tRenews Dec 20, 2026\nSpent this period\t$61.50\tView detailed usage", { renewsOn: "2026-12-20", split: { subscriptionUsd: 0, topupUsd: 40.25, spentPeriodUsd: 61.5, grantedUsd: 20 } }],
    ["nous:billing", "Balance breakdown\n$32.65\nTop-up credits\n$4.25\nSubscription credits\n$28.40\nRenews Dec 20, 2026\nSpent this period\n$1.60", { balanceUsd: 32.65, renewsOn: "2026-12-20", split: { subscriptionUsd: 28.40, topupUsd: 4.25, spentPeriodUsd: 1.60 } }],
    ["fal:usage", "Usage\nDec 1 - Dec 30\nTotal Cost\n$1,204.50", { spentUsd: 1204.5, period: "month" }],
  ])("%s", (id, text, want) => expect(of(id, text)).toEqual(want));

  it.each<[string, string, string]>([
    ["two amounts for one label", "exa:billing", "Balance\n$5.00\nsomething\nBalance\n$6.00"],
    ["an amount on either side of a label", "exa:billing", "$5.00\nBalance\n$6.00"],
    ["a setting's amount", "anthropic:console-billing", "Reload when balance is below $5.00\nAdd to balance $20"],
    ["a spend, which is never a balance", "nous:billing", "Credit source\n$40.50\nSpend"],
    ["a spend with no period", "fal:usage", "Total Cost\n$4.00"],
    ["a percent that isn't said to be used or left", "google:gemini-usage", "Weekly limit\n40%\nResets Dec 31 at 6:23 AM"],
    ["a plan that is only offered", "openai:chatgpt-billing", "Upgrade to ChatGPT Pro"],
    ["two plans", "openai:chatgpt-billing", "ChatGPT Plus\nChatGPT Pro"],
  ])("takes none from %s", (_what, id, text) => expect(figuresFrom(text, page(id), TODAY)).toEqual({ code: "not_on_page" }));

  it("reads a day as pages write it, and the next one where no year stands", () => {
    for (const [text, day] of [["on January 16, 2027", "2027-01-16"], ["Jan 2", "2027-01-02"], ["31 Dec", "2026-12-31"], ["1/16/2027", "2027-01-16"], ["2027-01-16", "2027-01-16"], ["soon", null], ["Mayor 5", null]] as const) expect(dayFrom(text, TODAY), text).toBe(day);
  });

  it("reads a shortened amount at its size, and none it can't be sure of", () => {
    const of = (amount: string) => figuresFrom(`Current balance\n${amount}`, { id: "exa:billing", reads: ["balance"] }, "2026-12-30")["balanceUsd"];
    expect([of("$1.2K"), of("$1,234.50"), of("$3M"), of("$1.2 million"), of("$12abc"), of("$1,234x")]).toEqual([1200, 1234.5, 3_000_000, undefined, undefined, undefined]);
  });

  it("compares two readings by figure, with room for the minutes between them", () => {
    const at = { at: new Date("2026-12-30T15:00:00Z"), zone: "America/New_York" };
    const made = (id: string, answer: object) => (readingFrom({ code: "ok", ...answer }, page(id), at) as { reading: PageReading }).reading;
    const usage = (percent: number, window = "Weekly limit") => made("google:gemini-usage", { usage: [{ window, percent, basis: "used", resets: "in 3 hr" }] });
    expect(differing(usage(10), usage(12, "Weekly"))).toEqual([]);
    expect(differing(usage(10), usage(20))).toEqual(["usage"]);
    expect(differing(usage(10), usage(10, "5-hour"))).toEqual(["usage"]);
    const balance = (balanceUsd?: number) => made("exa:billing", { balanceUsd });
    expect(differing(balance(10), balance(10.04))).toEqual([]);
    expect(differing(balance(10), balance(11))).toEqual(["balance"]);
    expect(differing(balance(), balance(11))).toEqual(["balance (the code found none)"]);
    expect(differing(balance(11), balance())).toEqual(["balance (only the code found it)"]);
  });

  it("the page's shape holds no word but the money ones, and no number", () => {
    const shape = shapeOf("Hello Ada Lovelace\nada@example.org\nCredit balance\n$1,234.56\nVisa 4242 4242\nRenews Jan 5, 2027\n1 Main Street\nplain\nplain");
    expect(shape).toContain("credit balance");
    expect(shape).toContain("$ 9");
    expect(shape).toContain("renews jan 9 9");
    expect(shape.join(" ")).not.toMatch(/ada|lovelace|example|main|visa|hello|plain|[0-8]/i);
  });
});

describe("the hand-over from Claude to the code", () => {
  const EXA = page("exa:billing");
  const TEXT = "Current balance\n$28.90";
  function harness(opts: { code?: () => CodeVisit; claude?: () => unknown; driverOk?: boolean; on?: boolean; trust?: PageTrust } = {}) {
    const store = new Store(":memory:");
    const events: { type: string; msg: string }[] = [];
    let now = Date.parse("2026-12-30T10:45:00Z");
    const ran: string[] = [];
    const flags = { driverOk: opts.driverOk ?? true };
    const trust = opts.trust ?? new PageTrust(null);
    const reader = new PageReader({
      store,
      config: () => paymentsSchema.parse({ pages: ["exa:billing"], pages_code: opts.on ?? true }),
      seats: () => null,
      browse: (request: BrowseRequest) => {
        ran.push("claude");
        const gate = request.rules!.gate!;
        const snippets = request.rules!.snippets!;
        snippets.onResult!(KEYSCAN, '{"keyscan":0}', false);
        gate.onResult!("get_page_text", TEXT, false);
        return Promise.resolve({ ok: true, failure: null, answer: opts.claude?.() ?? { code: "ok", balanceUsd: 28.9 }, steps: 6, ms: 900 } as unknown as BrowseOutcome);
      },
      byCode: async () => (ran.push("code"), opts.code?.() ?? { code: "text", text: TEXT, ms: 5 }),
      trust,
      makeRunning: () => false,
      driver: () => (flags.driverOk ? { ok: true } : { ok: false, why: "allowance" }),
      subscriptions: () => new PaygSubscriptions({ store, now: () => new Date(now) }).list(),
      accounts: async () => [{ id: "exa-1", provider: "exa" }],
      ledger: new PaygReadings(store),
      record: (e) => events.push(e),
      now: () => new Date(now),
      settle: async () => undefined,
    });
    const read = async () => {
      now += 2 * 3_600_000;
      ran.length = 0;
      const started = await reader.readNow("exa:billing");
      const outcome = "started" in started ? await started.started : started;
      return { outcome, ran: [...ran], msg: events.filter((e) => e.type === "payments.page").at(-1)?.msg ?? "" };
    };
    return { reader, read, trust, flags, events, store };
  }

  it("Claude's figures count until the code's were the same twice; then Claude never opens the page again", async () => {
    const h = harness();
    for (let n = 0; n < AGREE; n++) {
      const { outcome, ran, msg } = await h.read();
      expect([outcome, ran]).toEqual([{ page: "exa:billing", code: "ok", figures: 1 }, ["code", "claude"]]);
      expect(msg).toContain("read by Claude");
    }
    expect(h.events.at(-1)!.msg).toContain("reads this page alone from now on");
    h.flags.driverOk = false;
    const alone = await h.read();
    expect([alone.outcome, alone.ran]).toEqual([{ page: "exa:billing", code: "ok", figures: 1 }, ["code"]]);
    expect(alone.msg).toContain("read by code");
    expect((await h.reader.pages()).find((p) => p.id === EXA.id)!.by).toBe("code");
    expect(h.store.latestPaygReading("exa-1", "page")).toMatchObject({ balanceUsd: 28.9 });
  });

  it("a figure that isn't Claude's starts the count again, and the event names it and no amount", async () => {
    let usd = 28.9;
    const h = harness({ claude: () => ({ code: "ok", balanceUsd: usd }) });
    await h.read();
    usd = 11;
    const { msg } = await h.read();
    expect(msg).toContain("the code differs in balance");
    expect(msg).not.toMatch(/28|11\b/);
    usd = 28.9;
    await h.read();
    expect(h.trust.sure(EXA.id)).toBe(false);
    await h.read();
    expect(h.trust.sure(EXA.id)).toBe(true);
  });

  it.each(["key_on_page", "challenge"] as const)("%s by the code holds the page, and Claude isn't sent there", async (code) => {
    const h = harness({ code: () => ({ code, why: "x", ms: 1 }) });
    const { ran, outcome } = await h.read();
    expect([ran, outcome]).toEqual([["code"], { page: "exa:billing", code, figures: 0 }]);
    expect((await h.reader.pages()).find((p) => p.id === EXA.id)!.held).toBe(true);
  });

  it("while a page isn't the code's, an extension that is away leaves it to Claude as before; after, nobody else reads it", async () => {
    let there = false;
    const h = harness({ code: () => (there ? { code: "text", text: TEXT, ms: 1 } : { code: "absent", why: "the extension isn't there", ms: 1 }) });
    expect((await h.read()).ran).toEqual(["code", "claude"]);
    there = true;
    await h.read();
    await h.read();
    there = false;
    const { ran, outcome } = await h.read();
    expect([ran, outcome]).toEqual([["code"], { page: "exa:billing", code: "chrome_absent", figures: 0 }]);
  });

  it("a figure it was never seen to read, or one it reads no more, brings Claude back beside it", async () => {
    let text = TEXT;
    let answer: object = { code: "ok", balanceUsd: 28.9 };
    const h = harness({ code: () => ({ code: "text", text, ms: 1 }), claude: () => answer });
    await h.read();
    await h.read();
    text = "Current balance\n$1.2 million";
    answer = { code: "ok", balanceUsd: 1200000 };
    const gone = await h.read();
    expect(gone.ran).toEqual(["code", "claude"]);
    expect(h.trust.sure(EXA.id)).toBe(false);
    expect(h.events.some((e) => e.msg.includes("(balance is gone)"))).toBe(true);
    const made = { held: ["balance"], unread: [] };
    expect(h.trust.doubt(EXA.id, made)).toBeNull();
    expect(h.trust.doubt(EXA.id, { held: ["balance"], unread: ["promo"] })).toBe("promo is spoken of and not read");
    expect(h.trust.doubt(EXA.id, { held: ["balance", "spent"], unread: [] })).toBe("spent is new");
  });

  it("a first reading that didn't stand is no agreement", async () => {
    let n = 0;
    const h = harness({ code: () => ({ code: "text", text: "Current balance\n$0.00", ms: 1 }), claude: () => ({ code: "ok", balanceUsd: n++ % 2 ? 28.9 : 0 }) });
    // A figure above 0 was kept before.
    n = 1;
    await h.read();
    n = 0;
    const { msg, ran } = await h.read();
    expect(ran).toEqual(["code", "claude", "claude"]);
    expect(msg).not.toContain("are the same");
    expect(h.trust.sure(EXA.id)).toBe(false);
  });

  it("Claude gone between the two halves: the page stays due the same day", async () => {
    const at = new Date("2026-12-30T10:45:00Z");
    const h = harness({ code: () => ((h.flags.driverOk = false), { code: "text", text: TEXT, ms: 1 }) });
    const day = Array.from({ length: 48 }, (_, i) => new Date(Date.parse("2026-12-30T00:00:00Z") + i * 1_800_000));
    let slot = at;
    for (const d of day) if ((await h.reader.due(d)).length) { slot = d; break; }
    expect(await h.reader.due(slot)).toEqual(["exa:billing"]);
    await h.reader.tick(slot);
    expect(h.events.at(-1)!.msg).toContain("it stays due");
    expect(await h.reader.due(slot)).toEqual(["exa:billing"]);
  });

  it("switched off, everything is Claude's, and with Claude away nothing is read", async () => {
    const h = harness({ on: false });
    const { ran, msg } = await h.read();
    expect(ran).toEqual(["claude"]);
    expect(msg).not.toContain("read by");
    h.flags.driverOk = false;
    expect((await h.read()).outcome).toEqual({ refused: "driver_waiting" });
  });

  it("what is remembered outlives a restart, and holds no figure", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "ob-trust-")), "t.json");
    const h = harness({ trust: new PageTrust(path) });
    await h.read();
    await h.read();
    expect(new PageTrust(path).sure(EXA.id)).toBe(true);
    expect(readFileSync(path, "utf8")).not.toContain("28.9");
  });
});
