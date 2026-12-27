/**
 * The reply's own links (card g1, plan fbc9d20; contract §5.12, googlong's four points). The page code only hands back
 * the last reply's anchors as the page gives them (it was a bootstrap function until turns 147, 149 and 150, whose copies
 * dropped `;h=t` and changed `items:L,cut`); the runner filters them in linksFrom, where no copy can change anything.
 */
import { describe, expect, it } from "vitest";
import { JSDOM } from "jsdom";
import { SITE_DRIVERS, type SiteDriver } from "../src/seats/sites.ts";
import { LINKS_MAX, LINKS_READ, linksFrom, withoutTextFragment, OWN_HOSTS, parseSnippet, snippetsFor, TURN_FNS } from "../src/seats/snippets.ts";
import { turnAllowed } from "../src/seats/turn.ts";

/** Each site's page with the reply element its driver reads (as the snippet tests build them). */
const PAGES: Record<string, { url: string; around: (reply: string) => string }> = {
  "chatgpt.com": { url: "https://chatgpt.com/c/abc123", around: (reply) => `<div data-markdown-text-style="assistant-message">${reply}</div>` },
  "gemini.google.com": { url: "https://gemini.google.com/app/abc123", around: (reply) => `<model-response>${reply}</model-response>` },
  "claude.ai": { url: "https://claude.ai/chat/abc123", around: (reply) => `<div data-is-streaming="false">${reply}</div>` },
};

function anchorsOn(site: SiteDriver, body: string) {
  const dom = new JSDOM(`<!doctype html><body>${body}</body>`, { url: PAGES[site.site]!.url, runScripts: "outside-only" });
  Object.defineProperty(dom.window.HTMLElement.prototype, "innerText", { get(this: HTMLElement) { return this.textContent ?? ""; }, configurable: true });
  const s = snippetsFor(site);
  const read = (k: number) => parseSnippet(String(dom.window.eval(k ? s.linksPart(k) : s.linksCode))) as { items: [string, string][]; count: number; n?: number; k?: number; sum?: number };
  const first = read(0);
  // Card SE2b: a long list comes in several answers, the first saying how many; here put together as the runner does.
  if (first.n === undefined) return first;
  const rest = Array.from({ length: first.n - 1 }, (_, i) => read(i + 1));
  for (const [i, r] of rest.entries()) expect([r.k, r.n, r.sum, r.count]).toEqual([i + 1, first.n, first.sum, first.count]);
  return { ...first, items: [first, ...rest].flatMap((r) => r.items) };
}

const sites = Object.values(SITE_DRIVERS);

describe("the page code: the last reply's anchors as the page gives them (card g1)", () => {
  for (const site of sites) {
    it(`${site.site}: hands back each anchor's address and folded text, from the last reply only, and how many`, () => {
      const earlier = PAGES[site.site]!.around(`<a href="https://earlier.example/">an earlier reply</a>`);
      const last = PAGES[site.site]!.around(`<p>See <a href="/chat/xyz">  a relative\n address </a> and <a href="https://example.org/a?b=2">Example</a></p>`);
      expect(anchorsOn(site, `<a href="https://outside.example/">outside</a>${earlier}${last}`)).toEqual({
        seat: "links",
        items: [[new URL("/chat/xyz", PAGES[site.site]!.url).href, "a relative address"], ["https://example.org/a?b=2", "Example"]],
        count: 2,
        pills: 0,
      });
      expect(anchorsOn(site, `<p>no reply here</p>`)).toEqual({ seat: "links", items: [], count: 0, pills: 0 });
    });

    it(`${site.site}: hands back at most ${LINKS_READ} anchors, saying how many there were`, () => {
      const many = Array.from({ length: LINKS_READ + 5 }, (_, i) => `<a href="https://s${i}.example/">${i}</a>`).join(" ");
      const read = anchorsOn(site, PAGES[site.site]!.around(many)) as { items: [string, string][]; count: number };
      expect(read.items).toHaveLength(LINKS_READ);
      expect(read.count).toBe(LINKS_READ + 5);
    });

    it(`${site.site}: is plain standalone code, kept out of the bootstrap, allowed in a turn`, () => {
      const s = snippetsFor(site, "__s_ab12cd34", TURN_FNS);
      expect(s.boot).not.toContain('seat:"links"');
      expect(turnAllowed(s).has(s.linksCode)).toBe(true);
      // Card SE2b: 1,150 with a long list in several answers (480 with the citation pills' count, card n5; 400 before).
      expect(s.linksCode.length).toBeLessThan(1_150);
      // Nothing a copy could take for idle: no shorthand property, no assignment inside a try, no single-letter result.
      expect(s.linksCode).toContain("items:items,count:anchors.length");
      expect(s.linksCode).not.toContain("try");
      expect([...s.linksCode].every((c) => c.charCodeAt(0) < 127)).toBe(true);
    });
  }
});

describe("the runner's filter: googlong's four points (contract §5.12)", () => {
  it("keeps page order and the label as shown, the first of duplicates, http(s) only, query left as found", () => {
    const read: [string, string][] = [
      ["https://example.org/a?utm_source=chatgpt.com&b=2", "Example A"],
      ["https://news.example.com/b", "1"],
      ["https://example.org/a?utm_source=chatgpt.com&b=2", "again"],
      ["http://plain.example.net/", "plain.example.net"],
      ["javascript:void(0)", "a script"],
      ["mailto:someone@example.org", "mail"],
      ["not a url", "broken"],
    ];
    expect(linksFrom("chatgpt.com", read, read.length)).toEqual({
      items: [
        { url: "https://example.org/a?utm_source=chatgpt.com&b=2", label: "Example A" },
        { url: "https://news.example.com/b", label: "1" },
        { url: "http://plain.example.net/", label: "plain.example.net" },
      ],
      cut: false,
    });
  });

  for (const site of sites) {
    it(`${site.site}: leaves out the site's own hosts and their subdomains, the conversation's address among them`, () => {
      const own = OWN_HOSTS[site.site]!;
      const read: [string, string][] = [
        [`${PAGES[site.site]!.url}`, "the conversation"],
        ...own.map((o, i): [string, string] => [`https://${o.includes("/") ? `${o}/page` : `sub${i}.${o}/page`}`, `own ${i}`]),
        ...own.filter((o) => !o.includes("/")).map((o, i): [string, string] => [`https://${o}/x`, `bare own ${i}`]),
        ["https://source.example/kept", "kept"],
      ];
      expect(linksFrom(site.site, read, read.length)).toEqual({ items: [{ url: "https://source.example/kept", label: "kept" }], cut: false });
    });
  }

  it("covers a path entry's path only: gemini keeps another of support.google.com's pages", () => {
    const read: [string, string][] = [["https://support.google.com/gemini/answer/1", "help"], ["https://support.google.com/websearch/answer/2", "search help"]];
    expect(linksFrom("gemini.google.com", read, 2).items).toEqual([{ url: "https://support.google.com/websearch/answer/2", label: "search help" }]);
  });

  it("gives a google.<tld>/url wrapper's own http(s) target, else the wrapper unchanged", () => {
    const read: [string, string][] = [
      ["https://www.google.com/url?q=https%3A%2F%2Ftarget.example%2Fpath%3Fx%3D1&sa=D", "wrapped"],
      ["https://www.google.com/url?sa=D", "no target"],
      ["https://www.google.co.uk/url?url=https://uk.example/", "uk"],
      ["https://www.google.com/url?q=javascript:alert(1)", "not http"],
      ["https://www.google.com/search?q=https://not.a.wrapper/", "a search"],
    ];
    expect(linksFrom("chatgpt.com", read, read.length).items).toEqual([
      { url: "https://target.example/path?x=1", label: "wrapped" },
      { url: "https://www.google.com/url?sa=D", label: "no target" },
      { url: "https://uk.example/", label: "uk" },
      { url: "https://www.google.com/url?q=javascript:alert(1)", label: "not http" },
      { url: "https://www.google.com/search?q=https://not.a.wrapper/", label: "a search" },
    ]);
    // A wrapper whose target is the site's own is left out like any own address.
    expect(linksFrom("claude.ai", [["https://www.google.com/url?q=https://claude.ai/chat/1", "own"]], 1).items).toEqual([]);
  });

  it(`stops at ${LINKS_MAX}, cut; and is cut where the page held more than the code handed back`, () => {
    const many = Array.from({ length: LINKS_MAX + 7 }, (_, i): [string, string] => [`https://s${i}.example/`, String(i)]);
    const read = linksFrom("chatgpt.com", many, many.length);
    expect(read.items).toHaveLength(LINKS_MAX);
    expect(read.items[0]).toEqual({ url: "https://s0.example/", label: "0" });
    expect(read.cut).toBe(true);
    expect(linksFrom("chatgpt.com", many.slice(0, LINKS_MAX), LINKS_MAX).cut).toBe(false);
    expect(linksFrom("chatgpt.com", many.slice(0, 3), LINKS_READ + 1)).toMatchObject({ cut: true });
    expect(linksFrom("chatgpt.com", many.slice(0, 3), LINKS_READ).cut).toBe(false);
  });

  it("leaves an icon font's private-use glyphs out of a label, as turn 154's claude.ai chips carried them", () => {
    const read: [string, string][] = [["https://en.wikipedia.org/wiki/List_of_rivers_of_Europe", "Wikipedia \uE015"], ["https://worldatlas.com/x", "\uF8FF The Longest Rivers \uE000of Europe"]];
    expect(linksFrom("claude.ai", read, 2).items.map((l) => l.label)).toEqual(["Wikipedia", "The Longest Rivers of Europe"]);
    // Other characters past ASCII stay: a dash, accents, a non-Latin script.
    expect(linksFrom("claude.ai", [["https://x.example/", "Volga — Нижний Новгород, Zürich"]], 1).items[0]!.label).toBe("Volga — Нижний Новгород, Zürich");
  });

  it("folds and cuts a label to 200 characters", () => {
    const long = `  ${"word ".repeat(80)}\n  end`;
    expect(linksFrom("chatgpt.com", [["https://long.example/", long]], 1).items[0]!.label).toBe(long.replace(/\s+/g, " ").trim().slice(0, 200));
  });

  it("names each site's own hosts: its pages, its sign-in and its own help", () => {
    expect(OWN_HOSTS).toEqual({
      "chatgpt.com": ["chatgpt.com", "auth.openai.com", "help.openai.com"],
      "gemini.google.com": ["gemini.google.com", "accounts.google.com", "myaccount.google.com", "policies.google.com", "support.google.com/gemini"],
      "claude.ai": ["claude.ai", "support.anthropic.com", "support.claude.com"],
    });
    expect(linksFrom("nowhere.example", [["https://chatgpt.com/c/1", "kept where the site has no list"]], 1).items).toHaveLength(1);
  });

  it("gives what turns 147 and 148 read as their answers did (chatgpt.com's Sources, gemini's one source)", () => {
    const chatgpt: [string, string][] = [
      ["https://www.nnov.ec/en/Volga?utm_source=chatgpt.com", "Volga River — Nizhny Novgorod"],
      ["https://www.danubecommission.org/uploads/doc/2018/DC_A5_leaflet_final_web.pdf?utm_source=chatgpt.com", "Danube River — Danube Commission"],
      ["https://www.sciencedirect.com/science/chapter/edited-volume/pii/B9780081026120000225?utm_source=chatgpt.com", "Ural River Basin — ScienceDirect"],
    ];
    expect(linksFrom("chatgpt.com", chatgpt, 3)).toEqual({ items: chatgpt.map(([url, label]) => ({ url, label })), cut: false });
    const gemini: [string, string][] = Array.from({ length: 3 }, (): [string, string] => ["https://www.worldatlas.com/rivers/10-longest-rivers-in-europe.html", "World Atlas - 10 Longest Rivers In Europe"]);
    expect(linksFrom("gemini.google.com", gemini, 3).items).toHaveLength(1);
  });
});

// Card g4b's follow-up (turn 190): Google's text-fragment directive is a highlight hint, not part of the address.
describe("a link's text-fragment directive", () => {
  it("is dropped, alone or after a fragment, and any other fragment or query is kept", () => {
    expect(withoutTextFragment("https://a.example/b#:~:text=one%20two")).toBe("https://a.example/b");
    expect(withoutTextFragment("https://a.example/b#sec:~:text=x")).toBe("https://a.example/b#sec");
    expect(withoutTextFragment("https://a.example/b#sec")).toBe("https://a.example/b#sec");
    expect(withoutTextFragment("https://a.example/b?q=:~:x")).toBe("https://a.example/b?q=:~:x");
    expect(linksFrom("chatgpt.com", [["https://a.example/b#:~:text=x", "A"], ["https://a.example/b", "A again"]], 2).items).toEqual([{ url: "https://a.example/b", label: "A" }]);
  });
});

