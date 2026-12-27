/**
 * Card SE2b (the manager's ruling, 23 December 2026): how a long text is cut for the browser tool, and what the tool withholds staying withheld. The tool is modelled
 * here by its own rules (read in the extension's code, 1.0.121 and 1.0.122): an answer with `=` and one of `;` and `&` in it is not handed over, nor one that is
 * nothing but a token, a base64 or a hex string; one past 1,000 characters is cut at 1,000. What it blanks inside an answer (keys, card numbers, the page's own
 * fields) is tried at the end, by the page's wider rules. "Before" is the reading of 900-character pieces that ran until card SE2.
 */
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { SITE_DRIVERS } from "../src/seats/sites.ts";
import { fnv1a, heldBack, joinReply, LINKS_READ, parseSnippet, replySlices, SLICE, snippetsFor, TURN_FNS } from "../src/seats/snippets.ts";

const NOTICE = "[BLOCKED: Cookie/query string data]";
const tool = (answer: string): string =>
  (answer.includes("=") && (answer.includes(";") || answer.includes("&"))) || /^[\w-]+\.[\w-]+\.[\w-]+$/.test(answer) || /^[A-Za-z0-9+/]{20,}={0,2}$/.test(answer) || /^[a-f0-9]{32,}$/i.test(answer) ? NOTICE : answer.length > 1_000 ? `${answer.slice(0, 1_000)}[TRUNCATED: a string stops at 1,000 characters]` : answer;

type How = "withheld" | "cut" | "read";
const site = SITE_DRIVERS["gemini.google.com"];
const NAME = "__s_ab12cd34";

/** One page whose last reply and report hold the text given. */
function pageOf() {
  const dom = new JSDOM(`<!doctype html><body><model-response><message-content><div class="markdown"></div></message-content></model-response></body>`, { url: "https://gemini.google.com/app", runScripts: "outside-only" });
  let text = "";
  Object.defineProperty(dom.window.HTMLElement.prototype, "innerText", { get(this: HTMLElement) { return text; }, configurable: true });
  dom.window.Element.prototype.getClientRects = () => [{}] as unknown as DOMRectList;
  const holder = dom.window.document.createElement("div");
  const report = site.long!.report;
  // The page's own lookups, for these two elements only: the selectors are the site tests' own.
  const all = dom.window.document.querySelectorAll.bind(dom.window.document);
  dom.window.document.querySelectorAll = ((s: string) => (s === site.reply || s === report ? [holder] : all(s))) as typeof dom.window.document.querySelectorAll;
  const s = snippetsFor(site, NAME, TURN_FNS);
  dom.window.eval(s.boot!);
  return { dom, raw: (code: string) => String(dom.window.eval(code)), s, set: (t: string) => { text = t; } };
}

const before = (t: string, seat: string): How => {
  let how: How = "read";
  for (let i = 0; i < t.length; i += 900) {
    const got = tool(JSON.stringify({ seat, offset: i, len: t.length, part: t.slice(i, i + 900) }));
    if (got === NOTICE) return "withheld";
    if (!parseSnippet(got)) how = "cut";
  }
  return how;
};

type Page = ReturnType<typeof pageOf>;
function now(page: Page, t: string, kind: "reply" | "report"): { how: How; held: boolean; answers: string[] } {
  page.set(t);
  const sum = parseSnippet(tool(page.raw(kind === "reply" ? page.s.replySum : page.s.reportSum))) as { len: number; fnv: number; n: number };
  expect([sum.len, sum.fnv]).toEqual([t.length, fnv1a(t)]);
  const held = heldBack(sum);
  if (held) {
    // Not one slice is handed on, whichever is asked for.
    for (const k of [0, 1, 7]) expect(parseSnippet(page.raw(page.s[kind](k)))).toMatchObject({ offset: -1, part: "" });
    return { how: "withheld", held, answers: [] };
  }
  const answers = replySlices(sum).map((k) => page.raw(page.s[kind](k)));
  const got = answers.map(tool);
  if (got.includes(NOTICE)) return { how: "withheld", held, answers };
  const slices = got.map((g) => parseSnippet(g)).filter((g) => g !== null) as unknown as { offset: number; len: number; part: string }[];
  const joined = joinReply(slices, sum);
  if (joined.ok) expect(joined.text).toBe(t);
  return { how: joined.ok ? "read" : "cut", held, answers };
}

const rep = (n: number, f: (i: number) => string) => { let o = ""; for (let i = 0; o.length < n; i++) o += f(i); return o.slice(0, n); };
let seed = 20261223;
const rnd = (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return Math.floor((seed / 0x80000000) * n); };

const TWELVE: Record<string, string> = {
  plain: rep(40_000, () => "The quick brown fox jumps over it. "),
  json: rep(40_000, (i) => `"name": "value ${i}",\n`),
  quotes: '"'.repeat(40_000),
  breaks: "x" + "\n".repeat(39_998) + "x",
  backslashes: "\\".repeat(40_000),
  chinese: "漢字仮名交じり文".repeat(5_000),
  emoji: "😀".repeat(20_000),
  "a letter, then emoji": "a" + "😀".repeat(19_999),
  "lone surrogates": "\ud83d".repeat(40_000),
  "control characters": "\u0001".repeat(40_000),
  "a lone surrogate a line": rep(40_000, () => "text \udc00 text \n"),
  mix: rep(40_000, () => ['"', "\\", "\n", "x", "é", "😀", "\ud83d", "漢"][rnd(8)]!),
};

describe("a long text is cut so that every answer comes back whole (cards SE2, SE2b)", () => {
  const page = pageOf();
  for (const kind of ["reply", "report"] as const) {
    it(`${kind}: twelve texts of 40,000 characters, each joined whole, no answer past 1,000 characters`, () => {
      for (const [name, t] of Object.entries(TWELVE)) {
        const { how, answers } = now(page, t, kind);
        expect(how, name).toBe("read");
        expect(Math.max(...answers.map((a) => a.length)), name).toBeLessThanOrEqual(1_000);
      }
      expect(now(page, TWELVE["plain"]!, kind).answers).toHaveLength(45);
      expect(now(page, TWELVE["json"]!, kind).answers.length).toBeLessThanOrEqual(60);
    });
  }
  it("a text that came back whole before is cut where it was before: the same answers, character for character", () => {
    const t = rep(9_500, (i) => `A paragraph of plain words, number ${i}, with a "quote" in it.${i % 4 ? " " : "\n"}`);
    expect(before(t, "reply")).toBe("read");
    expect(now(page, t, "reply").answers).toEqual(Array.from({ length: Math.ceil(t.length / SLICE) }, (_, k) => JSON.stringify({ seat: "reply", offset: k * SLICE, len: t.length, part: t.slice(k * SLICE, (k + 1) * SLICE) })));
  });
  it("moves a cut that would fall inside a surrogate pair by one character, on a plain text too", () => {
    const t = `a${"😀".repeat(1_000)}`;
    expect(before(t, "reply")).toBe("read");
    const { how, answers } = now(page, t, "reply");
    expect(how).toBe("read");
    for (const a of answers) expect((parseSnippet(a) as { part: string }).part).not.toMatch(/^[\udc00-\udfff]|[\ud800-\udbff]$/);
  });
});

describe("what the browser tool withheld stays withheld (the manager's boundary)", () => {
  const page = pageOf();
  it("a code-like reply is withheld whole wherever its characters land, though no new slice need hold both", () => {
    for (const filler of ["x", '"', "\n"]) {
      for (let gap = 1; gap < 890; gap += 37) {
        const t = `${filler.repeat(5)}a=1${filler.repeat(gap)};${filler.repeat(4_000)}`;
        expect(before(t, "reply")).toBe("withheld");
        expect(now(page, t, "reply")).toMatchObject({ how: "withheld", held: true });
        expect(now(page, t, "report")).toMatchObject({ how: "withheld", held: true });
      }
    }
  });
  it("six hundred random texts: never withheld before and let through now; whatever was read before is read now, both kinds", () => {
    const seen: Record<string, number> = {};
    for (let i = 0; i < 600; i++) {
      // From plain prose to dense code, with the three characters from never to often.
      const dense = [0, 1, 5, 30][rnd(4)]!;
      const marks = [0, 1, 3][rnd(3)]!;
      const size = 200 + rnd(6_000);
      const t = `s${rep(size, () => (rnd(1_000) < marks ? ["=", ";", "&"][rnd(3)]! : rnd(100) < dense ? ['"', "\n", "\\", "\t"][rnd(4)]! : ["word ", "a", "é", "😀", "漢"][rnd(5)]!))}e`;
      for (const kind of ["reply", "report"] as const) {
        const old = before(t, kind);
        const { how, held } = now(page, t, kind);
        if (old === "withheld") expect([how, held]).toEqual(["withheld", true]);
        else expect(held).toBe(false);
        if (old === "read") expect(how).toBe("read");
        seen[`${old} ${how}`] = (seen[`${old} ${how}`] ?? 0) + 1;
      }
    }
    // The comparison says something only if every kind came up, and the cut's own fault is what is mended.
    for (const kind of ["withheld withheld", "read read", "cut read"]) expect(seen[kind], JSON.stringify(seen)).toBeGreaterThan(50);
    expect(seen["withheld read"]).toBeUndefined();
  });
});

describe("the links in several answers, for their length alone (card SE2b)", () => {
  const read = (links: [string, string][]) => {
    const dom = new JSDOM(`<!doctype html><body><model-response><message-content><p id="r"></p></message-content></model-response></body>`, { url: "https://gemini.google.com/app", runScripts: "outside-only" });
    Object.defineProperty(dom.window.HTMLElement.prototype, "innerText", { get(this: HTMLElement) { return this.textContent ?? ""; }, configurable: true });
    const p = dom.window.document.createElement("p");
    for (const [href, label] of links) { const a = dom.window.document.createElement("a"); a.href = href; a.textContent = label; p.append(a); }
    const all = dom.window.document.querySelectorAll.bind(dom.window.document);
    dom.window.document.querySelectorAll = ((s: string) => (s === site.reply ? [p] : all(s))) as typeof dom.window.document.querySelectorAll;
    const s = snippetsFor(site);
    return (k: number) => String(dom.window.eval(k ? s.linksPart(k) : s.linksCode));
  };
  const plain = (n: number): [string, string][] => Array.from({ length: n }, (_, i) => [`https://news.example.org/2026/12/a-longer-address-of-story-${i}`, `The story's own headline, number ${i}`]);
  it("a short list is the one answer it was; a long one comes in parts under the cut, in order and whole", () => {
    expect(JSON.parse(read(plain(3))(0))).toEqual({ seat: "links", items: plain(3), count: 3, pills: 0 });
    const at = read(plain(LINKS_READ + 20));
    const n = (JSON.parse(at(0)) as { n: number }).n;
    const answers = Array.from({ length: n }, (_, k) => at(k));
    for (const a of answers) expect(tool(a)).toBe(a);
    expect(answers.flatMap((a) => (JSON.parse(a) as { items: unknown[] }).items)).toEqual(plain(LINKS_READ));
  });
  it("a list the tool would withhold as one answer gives none of it, in any part", () => {
    for (const links of [[...plain(30), ["https://example.org/a?b=2&c=3", "One"]], [["https://example.org/?b=2", "One"], ...plain(30), ["https://example.net/", "This & that"]]] as [string, string][][]) {
      const at = read(links);
      for (const k of [0, 1, 4]) expect(JSON.parse(at(k))).toEqual({ seat: "links", items: [], count: 0, held: true });
    }
  });
});

describe("a text cut at new places that has anything the tool holds back in it is not read at all", () => {
  /** Quotes enough that some old piece was past the cut: such a text could not be read before. */
  const heavy = rep(3_000, (i) => `"word ${i % 7}",\n`);
  const plain = rep(3_000, () => "plain words and no more ");
  // Made up, each in the form alone: none is anybody's.
  const things: Record<string, string> = {
    "a private key": "-----BEGIN RSA PRIVATE KEY-----\nAAAA",
    "an authenticator's address": "otpauth://totp/x",
    "a card number": "4000 0000 0000 0002",
    "a card number in full-width digits": "４０００００００００００００００２",
    "a card number with a mark that doesn't show": "4000\u200b0000\u200b0000\u200b0002",
    "a card number, two spaces between": "4000  0000  0000  0002",
    "a card number, a dash between spaces": "4000 - 0000 - 0000 - 0002",
    "a card number in three groups": "3782  822463  10005",
    "a card number with no-break spaces and dashes": "4000\u00a0\u2013\u00a00000\u00a0\u2013\u00a00000\u00a0\u2013\u00a00002",
    "a card number as an address has it": "4000%20%200000%20%200000%20%200002",
    "a social security number": 'SSN: "x" 123-45-6789',
    "a social security number before its words": "123-45-6789 is my social security number",
    "a social security number, spaces about its dashes": "SSN 123 - 45 - 6789",
    "a social security number in words": "Social Security no. 123 45 6789",
  };
  for (const kind of ["reply", "report"] as const)
    it(`${kind}: wherever it stands, whole or across a cut; the same text without it is read`, () => {
      const page = pageOf();
      expect(before(heavy, kind)).toBe("cut");
      expect(now(page, heavy, kind)).toMatchObject({ how: "read", held: false });
      for (const [name, thing] of Object.entries(things)) for (const at of [0, 600, 893, 895, 1_500, 2_990]) expect(now(page, `${heavy.slice(0, at)} ${thing} ${heavy.slice(at)}`, kind), name).toMatchObject({ how: "withheld", held: true });
      // A text cut where it always was: the tool's own check stands over what is inside a piece, as before; nothing is put together again that lies across a cut.
      for (const [name, thing] of Object.entries({ ...things, "an authenticator's address": "otpauth://totp/made-up-name" })) {
        const at = (from: number) => now(page, `${plain.slice(0, from)} ${thing} ${plain.slice(from)}`, kind);
        const across = thing.length > 20 ? 890 : 891;
        expect(before(`${plain.slice(0, across)} ${thing} ${plain.slice(across)}`, kind), name).toBe("read");
        expect(at(across), name).toMatchObject({ how: "withheld", held: true });
        for (const from of [100, 901, 1_000]) expect(at(from), name).toMatchObject({ how: "read", held: false });
      }
    });
  it("a filled field's value that lies across a cut leaves the text unread; inside a piece the tool blanks it; a field that isn't filled in, or short, says nothing", () => {
    const at = (page: ReturnType<typeof pageOf>, from: number, value: string) => now(page, `${plain.slice(0, from)} ${value} ${plain.slice(from)}`, "reply");
    const filled = (type: string, value: string, where: (page: ReturnType<typeof pageOf>, e: HTMLInputElement) => void) => {
      const page = pageOf();
      const e = page.dom.window.document.createElement("input");
      e.type = type;
      e.value = value;
      where(page, e);
      return page;
    };
    const main = (page: ReturnType<typeof pageOf>, e: HTMLInputElement) => void page.dom.window.document.body.append(e);
    const shadow = (page: ReturnType<typeof pageOf>, e: HTMLInputElement) => {
      const host = page.dom.window.document.createElement("div");
      page.dom.window.document.body.append(host);
      host.attachShadow({ mode: "open" }).append(e);
    };
    for (const where of [main, shadow]) for (const type of ["password", "text", "tel"]) {
      const page = filled(type, "made-up word", where);
      expect(at(page, 893, "made-up word")).toMatchObject({ how: "withheld", held: true });
      // Also the second time it stands in the text.
      expect(now(page, `made-up word ${plain.slice(0, 1_780)} made-up word ${plain}`, "reply")).toMatchObject({ how: "withheld", held: true });
      for (const from of [100, 910]) expect(at(page, from, "made-up word")).toMatchObject({ how: "read", held: false });
    }
    expect(at(filled("password", "short", main), 896, "short")).toMatchObject({ how: "read", held: false });
    expect(at(filled("hidden", "made-up word", main), 893, "made-up word")).toMatchObject({ how: "read", held: false });
  });
  it("digits that are no such number, across a cut", () => {
    const page = pageOf();
    for (const words of ["on 24 December 2026 at 10:30", "call 410-555-0100 or 410-555-0101", "123-45-6789 parts", "1,234,567,890,123"]) expect(now(page, `${plain.slice(0, 886)} ${words} ${plain}`, "reply"), words).toMatchObject({ how: "read", held: false });
  });
  it("a private key longer than a piece is across a cut wherever it stands, its end there or not", () => {
    const page = pageOf();
    const body = rep(1_600, (i) => `${"MIIEowIBAAKCAQEA".repeat(4)}${i % 10}\n`);
    for (const end of ["-----END RSA PRIVATE KEY-----", ""]) for (const at of [0, 300, 1_700]) expect(now(page, `${plain.slice(0, at)}\n-----BEGIN RSA PRIVATE KEY-----\n${body}${end}\n${plain.slice(at)}`, "reply")).toMatchObject({ how: "withheld", held: true });
    // Only named, across a cut or not: nothing to take apart.
    expect(now(page, `${plain.slice(0, 860)} the line "-----BEGIN" opens it, SSN stands for a number, and otpauth for ${plain}`, "reply")).toMatchObject({ how: "read", held: false });
  });
  it("an old piece that by itself is a token, a base64 or a hex string counts, though the answer around it hid that from the tool", () => {
    const page = pageOf();
    const quotes = '"'.repeat(900);
    for (const piece of ["A".repeat(900), "0a".repeat(450), `${"a".repeat(300)}.${"b".repeat(300)}.${"c".repeat(298)}`]) expect(now(page, quotes + piece + quotes, "reply")).toMatchObject({ how: "withheld", held: true });
    expect(now(page, `${quotes}${"A".repeat(899)} ${quotes}`, "reply")).toMatchObject({ how: "read" });
  });
  it("years, dates, prices and long words are no such thing", () => {
    const page = pageOf();
    for (const words of ["In 2024, 2025 and 2026.", "| 2023 | 2024 | 2025 | 2026 |", "2023\n2024\n2025\n2026", "2026-12-23 20:41", "$1,250,000.00", "The private key of the house", "(410) 555-0100"]) expect(now(page, heavy + words + heavy, "reply"), words).toMatchObject({ how: "read" });
  });
  it("the value of a filled field of the page, in a shadow root or a frame of its own too, is never handed on in a text cut at new places", () => {
    const page = pageOf();
    page.raw(`document.body.insertAdjacentHTML("beforeend",'<input type="password" id="p"><div id="h"></div><input type="checkbox" value="plainword">');document.getElementById("p").value="made-up-xxxxe";document.getElementById("h").attachShadow({mode:"open"}).innerHTML='<input id="c">';document.getElementById("h").shadowRoot.getElementById("c").value="other-made-up";const fr=document.createElement("iframe");document.body.append(fr);fr.contentDocument.body.innerHTML='<input id="i">';fr.contentDocument.getElementById("i").value="framed-made-up"`);
    for (const value of ["made-up-xxxxe", "other-made-up", "framed-made-up"]) expect(now(page, `${heavy}${value}${heavy}`, "reply")).toMatchObject({ how: "withheld", held: true });
    expect(now(page, `${heavy}plainword${heavy}`, "reply")).toMatchObject({ how: "read" });
  });
  it("a list of links past one answer goes by the same rule, and with the turn's page code gone gives nothing", () => {
    const row = (href: string): [string, string] => [href, "A headline"];
    const many = Array.from({ length: 40 }, (_, i) => row(`https://news.example.org/2026/12/story-${i}`));
    const s = snippetsFor(site, NAME, TURN_FNS);
    const at = (links: [string, string][], boot: boolean) => {
      const dom = new JSDOM(`<!doctype html><body><p id="r"></p></body>`, { url: "https://gemini.google.com/app", runScripts: "outside-only" });
      const p = dom.window.document.getElementById("r")!;
      Object.defineProperty(dom.window.HTMLElement.prototype, "innerText", { get(this: HTMLElement) { return this.textContent ?? ""; }, configurable: true });
      for (const [href, label] of links) { const a = dom.window.document.createElement("a"); a.href = href; a.textContent = label; p.append(a); }
      const all = dom.window.document.querySelectorAll.bind(dom.window.document);
      dom.window.document.querySelectorAll = ((q: string) => (q === site.reply ? [p] : all(q))) as typeof dom.window.document.querySelectorAll;
      if (boot) dom.window.eval(s.boot!);
      return JSON.parse(String(dom.window.eval(s.linksCode))) as { items: unknown[]; held?: boolean; n?: number };
    };
    expect(at(many, true).n).toBeGreaterThan(1);
    expect(at([...many, row("https://example.org/4000000000000002")], true)).toMatchObject({ items: [], held: true });
    expect(at(many, false)).toMatchObject({ items: [], held: true });
    expect(at(many.slice(0, 3), false).items).toHaveLength(3);
  });
});
