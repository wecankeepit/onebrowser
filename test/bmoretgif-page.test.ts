/**
 * M40 piece 4: bmoreTGIF's page, in jsdom against a stub daemon.
 *
 * Pinned: the issue's happenings as cards, in order, every word as text and a
 * link only for an http(s) address, pictures from the daemon's route by
 * weekend and id (never the file path), the hostname shown for the event's
 * page, the map and the curators; the owner's buttons, hidden from a
 * reader; Assemble starting and the page following it; Publish showing the doc
 * and PDF; a refusal said plainly; no block and no token each said.
 */
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it } from "vitest";
import { FLAG_KINDS } from "../src/bmoretgif/check.ts";

const HTML = readFileSync("src/ui/bmoretgif.html", "utf8");
const APP = readFileSync("src/ui/bmoretgif.js", "utf8");
/** The filter module the pages load first (plan 5c7455f). */
const FILTER = readFileSync("src/ui/bmoretgif-filter.js", "utf8");

const ISSUE = {
  weekend: { fri: "2026-10-23", sat: "2026-10-24", sun: "2026-10-25" },
  assembledAt: "2026-10-23T08:30:00.000Z",
  sources: [
    { id: "bmoreart", label: "BmoreArt", url: "https://bmoreart.test/events", state: "ok" },
    { id: "indivisible", label: "Indivisible", url: "https://calendar.google.com/calendar/embed?src=x", state: "failed" },
  ],
  happenings: [
    {
      id: "2026-10-23-opening-night",
      title: "Opening <b>night</b>",
      start: "2026-10-23T19:00",
      dayLabel: "Fri 7p (also Sat noon)",
      venue: "The Gallery",
      address: "12 Main St",
      mapUrl: "https://www.google.com/maps/search/?api=1&query=The%20Gallery",
      primaryUrl: "https://www.gallery.test/opening",
      ticketUrl: "https://www.eventbrite.com/e/opening-1",
      trailer: { url: "https://www.youtube.com/watch?v=aaaaaaaaaaa", title: "Live", channel: "The Gallery", views: 1000, human: "Six printmakers", from: "search" },
      place: { name: "The Main Hall at The Gallery", address: "12 Main St", mapsUrl: "https://maps.google.com/?cid=7", inCity: true },
      secondary: [{ source: "bmoreart", url: "https://bmoreart.test/e/1" }],
      image: { path: "/Users/someone/data/bmoretgif/2026-10-23/images/2026-10-23-opening-night.jpg", width: 1000, height: 750, from: "primary", source: "primary" },
      blurb: "Six printmakers open a big new show.",
      sources: ["bmoreart"],
      section: "one-weekend",
    },
    {
      id: "2026-10-24-walk",
      title: "Harbor walk",
      start: "2026-10-24T10:00",
      dayLabel: "Sat 10a",
      venue: null,
      mapUrl: null,
      primaryUrl: "javascript:alert(1)",
      secondary: [],
      image: null,
      blurb: "",
      sources: ["bmoreart", "indivisible"],
      section: "one-weekend",
    },
  ],
};

const STATE = (over: Record<string, unknown> = {}) => ({
  enabled: true,
  hour: 4,
  timezone: "America/New_York",
  weekend: ISSUE.weekend,
  status: { running: false, why: null, friday: null, startedAt: null },
  latest: { id: 7, friday: "2026-10-23", started: "x", finished: "2026-10-23T08:30:00.000Z", state: "ok", why: "assemble", reason: null, doc_url: null, pdf_url: null, counts: null },
  issue: ISSUE,
  ...over,
});

let dom: JSDOM;
let asked: { path: string; method: string; body?: string }[];
afterEach(() => dom?.window.close());

/** The page against a stub daemon, opened at a view (`#make`, …) when one is given; `before` runs ahead of the page's script. */
async function open(answers: Record<string, (body?: string) => { status: number; body: unknown }>, view = "", before?: (window: JSDOM["window"]) => void) {
  asked = [];
  dom = new JSDOM(HTML, { url: `http://127.0.0.1:7700/ui/bmoretgif.html${view}`, pretendToBeVisual: true, runScripts: "outside-only" });
  const { window } = dom;
  const dialog = window.document.getElementById("token-dialog") as HTMLDialogElement & { showModal: () => void; close: () => void };
  dialog.showModal = () => dialog.setAttribute("open", "");
  dialog.close = () => dialog.removeAttribute("open");
  Object.defineProperty(window, "fetch", {
    configurable: true,
    value: async (path: string, init: { method?: string; body?: string }) => {
      const method = init?.method ?? "GET";
      asked.push({ path, method, ...(init?.body ? { body: init.body } : {}) });
      // The state of the weekend chosen (`?friday=`) is answered as the state, unless a test answers it apart.
      const answer = (answers[`${method} ${path}`] ?? answers[`${method} ${path.split("?")[0]}`])?.(init?.body) ?? { status: 404, body: {} };
      return { ok: answer.status < 300, status: answer.status, json: async () => answer.body };
    },
  });
  before?.(window);
  window.eval(FILTER);
  window.eval(APP);
  await settle(window);
  return window;
}
const settle = async (window: JSDOM["window"]) => {
  for (let i = 0; i < 4; i++) await new Promise((resolve) => window.setTimeout(resolve, 0));
};

describe("the preview", () => {
  it("shows each happening as a card, in order, every word as text, pictures from the daemon's route", async () => {
    const window = await open({ "GET /api/bmoretgif": () => ({ status: 200, body: STATE() }) });
    const doc = window.document;
    expect(doc.getElementById("weekend")!.textContent).toBe("Friday, October 23 – Sunday, October 25, 2026");
    expect(doc.getElementById("assembled")!.textContent).toMatch(/^Assembled .+: 2 happenings\.$/);
    expect(doc.getElementById("state")!.textContent).toBe("");
    const cards = [...doc.querySelectorAll("#happenings .happening")];
    // The owner's card (0860600): no title printed, none "via"; the title names the card for a screen reader.
    expect(cards.map((c) => c.getAttribute("aria-label"))).toEqual(["Opening <b>night</b>", "Harbor walk"]);
    expect(doc.querySelectorAll("#happenings h3, #happenings .via, #happenings .venue")).toHaveLength(0);
    const img = cards[0]!.querySelector("img.picture") as HTMLImageElement;
    expect(img.getAttribute("src")).toBe("/api/bmoretgif/images/2026-10-23/2026-10-23-opening-night.jpg");
    expect(img.getAttribute("src")).not.toContain("/Users/");
    // Top to bottom: the picture, the description, row 1, row 2, the foot.
    expect([...cards[0]!.children].map((c) => c.className)).toEqual(["picture", "blurb", "row1", "row2", "foot"]);
    expect(cards[0]!.querySelector(".blurb")!.textContent).toBe("Six printmakers open a big new show.");
    // Row 1: its domain | its ticketing domain | its place, linked to its Maps place; no trailer, no map word.
    const links = [...cards[0]!.querySelectorAll(".row1 a")].map((a) => [a.textContent, (a as HTMLAnchorElement).href, (a as HTMLAnchorElement).rel]);
    expect(links).toEqual([
      ["gallery.test", "https://www.gallery.test/opening", "noopener noreferrer"],
      ["eventbrite.com", "https://www.eventbrite.com/e/opening-1", "noopener noreferrer"],
      ["the main hall at the gallery", "https://maps.google.com/?cid=7", "noopener noreferrer"],
    ]);
    // Lower case, each "|" held to the item before it by a no-break space (plan d14be3c).
    expect(cards[0]!.querySelector(".row1")!.textContent).toBe("gallery.test\u00a0| eventbrite.com\u00a0| the main hall at the gallery");
    expect(cards[0]!.querySelector(".row2")!.textContent).toBe("Fri 7p (also Sat noon)");
    expect([...cards[0]!.querySelectorAll(".foot .icon")].map((i) => [i.textContent, i.getAttribute("title")])).toEqual([["B", "BmoreArt"]]);
    // No picture, no description, a javascript: address and no place: none of those lines, never a placeholder.
    expect(cards[1]!.querySelector("img, .picture")).toBeNull();
    expect(cards[1]!.querySelector(".blurb")).toBeNull();
    expect(cards[1]!.textContent).not.toMatch(/No blurb/);
    expect(cards[1]!.querySelector(".row1")).toBeNull();
    expect(cards[1]!.querySelector(".row2")!.textContent).toBe("Sat 10a");
    expect([...cards[1]!.querySelectorAll(".foot .icon")].map((i) => i.textContent)).toEqual(["B", "I"]);
    // The curators thanked, each by its mark, a failed one marked.
    expect([...doc.querySelectorAll("#sources li")].map((li) => li.textContent)).toEqual(["B BmoreArt", "I Indivisible (failed)"]);
  });

  /** Plan 9987ed3: each foot mark credits its curator by a link; the key lists every source by its mark and its linked name. */
  it("links each foot mark to its curator's credit, none without one, and keys every mark to its curator", async () => {
    const issue = {
      ...ISSUE,
      sources: [
        { ...ISSUE.sources[0]!, creditUrl: "https://bmoreart.test/events" },
        { ...ISSUE.sources[1]!, creditUrl: "javascript:alert(1)" },
        { id: "cards", label: "Code Cards", url: "https://cards.test/", state: "ok", curated: "questionable", creditUrl: "https://cards.test/" },
      ],
      icons: [{ source: "bmoreart", data: "data:image/png;base64,iVBO" }],
      happenings: [{ ...ISSUE.happenings[1]!, sources: ["bmoreart", "indivisible", "cards"] }],
    };
    const window = await open({ "GET /api/bmoretgif": () => ({ status: 200, body: STATE({ issue }) }) });
    const doc = window.document;
    const foot = doc.querySelector("#happenings .happening .foot")!;
    // In the order listed: each a link around its mark as printed, or the mark alone when there is no address to give.
    expect([...foot.children].map((c) => [c.tagName, c.getAttribute("href"), c.getAttribute("target"), c.getAttribute("rel"), c.getAttribute("title")])).toEqual([
      ["A", "https://bmoreart.test/events", "_blank", "noopener", "BmoreArt"],
      ["SPAN", null, null, null, "Indivisible"],
      ["A", "https://cards.test/", "_blank", "noopener", "Code Cards"],
    ]);
    expect([...foot.querySelectorAll(".icon")].map((i) => [i.tagName, i.getAttribute("src") ?? i.textContent, i.classList.contains("dim")])).toEqual([
      ["IMG", "data:image/png;base64,iVBO", false],
      ["SPAN", "I", false],
      ["SPAN", "CC", true],
    ]);
    // The key: every source, one a line, its mark as the foot shows it, then its name linked to the same credit.
    const key = [...doc.querySelectorAll("#sources li")];
    expect(key.map((li) => li.getAttribute("data-source"))).toEqual(["bmoreart", "indivisible", "cards"]);
    expect(key.map((li) => [li.firstElementChild!.tagName, li.firstElementChild!.classList.contains("icon"), li.firstElementChild!.getAttribute("src") ?? li.firstElementChild!.textContent])).toEqual([
      ["IMG", true, "data:image/png;base64,iVBO"],
      ["SPAN", true, "I"],
      ["SPAN", true, "CC"],
    ]);
    expect(key.map((li) => li.querySelector("a")?.getAttribute("href") ?? null)).toEqual(["https://bmoreart.test/events", null, "https://cards.test/"]);
    expect(key.map((li) => li.textContent)).toEqual([" BmoreArt", "I Indivisible (failed)", "CC Code Cards (not curated per item)"]);
    expect(key[2]!.firstElementChild!.classList.contains("dim")).toBe(true);
    // An issue from before the credit: no mark or name linked, never to the source's own address (a feed, an embed).
    const before = await open({ "GET /api/bmoretgif": () => ({ status: 200, body: STATE() }) });
    expect(before.document.querySelectorAll(".foot a, #sources a")).toHaveLength(0);
  });

  /** 6a7c4df (2): a curator's mark links to its own page for the happening when the card carries one, else to its credit. */
  it("links a foot mark to the curator's own page for the happening, its first safe one, else to its credit", async () => {
    const issue = {
      ...ISSUE,
      sources: [
        { ...ISSUE.sources[0]!, creditUrl: "https://bmoreart.test/events" },
        { ...ISSUE.sources[1]! },
        { id: "cards", label: "Code Cards", url: "https://cards.test/", state: "ok", curated: "questionable", creditUrl: "https://cards.test/" },
      ],
      happenings: [
        {
          ...ISSUE.happenings[1]!,
          sources: ["bmoreart", "indivisible", "cards"],
          curatorPages: [
            { source: "cards", url: "javascript:alert(1)" },
            { source: "bmoreart", url: "https://bmoreart.test/events/b-show?instance=7" },
            { source: "bmoreart", url: "https://bmoreart.test/events/other" },
            { source: "indivisible", url: "https://indivisible.test/e/b-show" },
            { source: "elsewhere", url: "https://elsewhere.test/b-show" },
          ],
        },
      ],
    };
    const window = await open({ "GET /api/bmoretgif": () => ({ status: 200, body: STATE({ issue }) }) });
    const foot = window.document.querySelector("#happenings .happening .foot")!;
    expect([...foot.children].map((c) => [c.tagName, c.className, c.getAttribute("href"), c.getAttribute("target"), c.getAttribute("rel"), c.getAttribute("title")])).toEqual([
      ["A", "credit", "https://bmoreart.test/events/b-show?instance=7", "_blank", "noopener", "BmoreArt"],
      ["A", "credit", "https://indivisible.test/e/b-show", "_blank", "noopener", "Indivisible"],
      ["A", "credit", "https://cards.test/", "_blank", "noopener", "Code Cards"],
    ]);
    expect([...foot.children].map((c) => c.firstElementChild!.classList.contains("icon"))).toEqual([true, true, true]);
    // The key still links each name to its credit, never to one card's page.
    expect([...window.document.querySelectorAll("#sources li")].map((li) => li.querySelector("a")?.getAttribute("href") ?? null)).toEqual(["https://bmoreart.test/events", null, "https://cards.test/"]);
  });

  /** 0860600: row 1 as collation set it, one link when its owner sells its own tickets; a curator's icon from the issue, a questionable one dimmed. */
  it("prints row 1 as the issue gives it, and each curator's icon at the foot", async () => {
    const happening = { ...ISSUE.happenings[0]!, row1: [{ label: "gallery.test", url: "https://www.gallery.test/tickets/opening", kind: "tickets" }, { label: "12 Main St", url: null, kind: "place" }], sources: ["bmoreart", "cards"] };
    const issue = { ...ISSUE, sources: [...ISSUE.sources, { id: "cards", label: "Code Cards", url: "https://cards.test/", state: "ok", curated: "questionable" }], icons: [{ source: "bmoreart", data: "data:image/png;base64,iVBO" }], happenings: [happening] };
    const window = await open({ "GET /api/bmoretgif": () => ({ status: 200, body: STATE({ issue }) }) });
    const card = window.document.querySelector("#happenings .happening")!;
    expect(card.querySelector(".row1")!.textContent).toBe("gallery.test\u00a0| 12 main st");
    expect([...card.querySelectorAll(".row1 a")].map((a) => a.getAttribute("href"))).toEqual(["https://www.gallery.test/tickets/opening"]);
    // A confident trailer (plan 289b728), printed in the order and the words given (plan d14be3c).
    const trailed = { ...happening, row1: [happening.row1[0], { label: "Bloody Crying Twinks on youtube", url: "https://www.youtube.com/watch?v=aaaaaaaaaaa", kind: "trailer" }, happening.row1[1]] };
    const withTrailer = await open({ "GET /api/bmoretgif": () => ({ status: 200, body: STATE({ issue: { ...issue, happenings: [trailed] } }) }) });
    const row = withTrailer.document.querySelector("#happenings .row1")!;
    expect(row.textContent).toBe("gallery.test\u00a0| bloody crying twinks on youtube\u00a0| 12 main st");
    expect(row.querySelector("a:last-of-type")!.getAttribute("href")).toBe("https://www.youtube.com/watch?v=aaaaaaaaaaa");
    // No line can open with a separator: every one follows a no-break space, and every break is after it.
    expect([...row.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent)).toEqual(["\u00a0| ", "\u00a0| "]);
    const icons = [...card.querySelectorAll(".foot .icon")];
    expect(icons.map((i) => [i.tagName, i.getAttribute("src") ?? i.textContent, i.classList.contains("dim")])).toEqual([
      ["IMG", "data:image/png;base64,iVBO", false],
      ["SPAN", "CC", true],
    ]);
  });

  /** Plan d4ec37c: an issue assembled with pictures later shows a grey box where a card's picture will be. */
  it("shows a grey box where a card's picture will be while its pictures are to come, and none once they are done", async () => {
    const later = await open({ "GET /api/bmoretgif": () => ({ status: 200, body: STATE({ issue: { ...ISSUE, pictureStage: "later" } }) }) });
    const [withPicture, without] = [...later.document.querySelectorAll("#happenings .happening")];
    expect(withPicture!.querySelector("img.picture")).not.toBeNull();
    expect(without!.querySelector(".picture.to-come")!.textContent).toBe("picture to come");
    const done = await open({ "GET /api/bmoretgif": () => ({ status: 200, body: STATE({ issue: { ...ISSUE, pictureStage: "done" } }) }) });
    expect(done.document.querySelector(".to-come")).toBeNull();
  });

  /** card.ts's numbers reach the page as they are (c7e5d83): the CSS file is cardCss(), byte for byte. */
  it("takes its card's numbers from card.ts, and its type from them", async () => {
    const { cardCss } = await import("../src/bmoretgif/card.ts");
    expect(readFileSync("src/ui/bmoretgif-card.css", "utf8").replace(/^\/\*.*\*\/\n/, "")).toBe(cardCss());
    expect(HTML).toContain('href="./bmoretgif-card.css"');
    const css = readFileSync("src/ui/bmoretgif.css", "utf8");
    for (const variable of ["--card-description-size", "--card-description-line", "--card-row-size", "--card-row-line", "--card-gap", "--card-icon", "--card-font"]) expect(css).toContain(`var(${variable})`);
  });

  it("says when there is no block, and asks for the token on a 401", async () => {
    const none = await open({ "GET /api/bmoretgif": () => ({ status: 404, body: { error: "not_configured" } }) });
    expect(none.document.getElementById("note")!.textContent).toMatch(/not configured/);
    const locked = await open({ "GET /api/bmoretgif": () => ({ status: 401, body: {} }) });
    expect(locked.document.getElementById("token-dialog")!.hasAttribute("open")).toBe(true);
  });
});

describe("v2's sections", () => {
  const V2 = {
    ...ISSUE,
    sources: [...ISSUE.sources, { id: "cards", label: "Code Cards", url: "https://cards.test/", state: "ok", curated: "questionable" }],
    happenings: [
      ...ISSUE.happenings,
      { id: "2026-10-23-a-long-play", title: "A Long Play", start: "2026-10-23T20:00", dayLabel: "Fri-Sat 8p, Sun 2p through Nov 8", through: "2026-11-08", venue: "Stage", mapUrl: null, primaryUrl: "https://www.theatre.test/play", secondary: [], image: null, blurb: "", sources: ["bmoreart"], section: "multi-weekend" },
    ],
    excluded: [{ title: "Meetup <i>Night</i>", reason: "uncurated", why: "no curated source highlighted it", start: "2026-10-24T18:00", sources: ["cards"] }],
  };
  V2.happenings.push({ id: "2026-10-24-the-trio", title: "The Trio", start: "2026-10-24T21:00", dayLabel: "Sat 9p", venue: "Club", mapUrl: null, primaryUrl: "https://club.test/trio", secondary: [], image: null, blurb: "", sources: ["bmoreart"], section: "sold-out", soldOut: { from: "tickets", url: "https://www.eventbrite.com/e/1", words: "This event is sold out." } } as never);

  it("shows the runs and the sold out as the same card, and keeps them out of the one-weekend cards", async () => {
    const window = await open({ "GET /api/bmoretgif": () => ({ status: 200, body: STATE({ issue: V2, operator: true }) }) });
    const doc = window.document;
    expect([...doc.querySelectorAll("#happenings .happening")].map((h) => h.getAttribute("aria-label"))).toEqual(["Opening <b>night</b>", "Harbor walk"]);
    // Every section's card is the same card (0860600): the run's too.
    const run = doc.querySelector("#runs .happening.card")!;
    expect(run.getAttribute("aria-label")).toBe("A Long Play");
    expect(run.querySelector(".row2")!.textContent).toBe("Fri-Sat 8p, Sun 2p through Nov 8");
    expect(run.querySelector(".row1 a")!.textContent).toBe("theatre.test");
    expect(run.querySelector(".picture, img")).toBeNull();
    expect([...doc.querySelectorAll(".contents li a")].map((a) => a.getAttribute("href"))).toEqual(["#one-weekend", "#multi-weekend", "#sold-out", "#standing"]);
    // Sold out: its card, and for the owner the words that said so.
    const sold = doc.querySelector("#sold-out-list .happening")!;
    expect(sold.getAttribute("aria-label")).toBe("The Trio");
    expect(sold.querySelector(".row2")!.textContent).toBe("Sat 9p");
    expect(sold.querySelector(".evidence")!.textContent).toBe("its ticket page: “This event is sold out.”");
    expect([...doc.querySelectorAll("#sources li")].map((li) => li.textContent)).toContain("CC Code Cards (not curated per item)");
  });

  /**
   * 3eaf3eb: the standing happenings this weekend, after sold out, compact, for every reader, not counted. Seven rows shaped
   * from the record's section (archive 20260327.txt from line 585): a full URL, a bare host, a platform's word alone, a
   * row with three starts (listed out of order, its first a Friday's), a Saturday morning's, a collation sighting, an
   * irregular one with none.
   */
  const STANDING = [
    { title: "Weekly Fri 8p magic show", venue: "Illusions Magic Bar", words: "weekly Fri 8p (also Sat 3p and 8p)", links: ["illusionsmagicbar.com"], starts: ["2026-10-24T15:00", "2026-10-23T20:00", "2026-10-24T20:00"], lastSeen: "2026-03-27", from: "record" },
    { title: "Pop-up print sale", venue: null, words: "irregular", links: [], starts: [], lastSeen: "2026-03-27", from: "record" },
    { title: "Mobtown Ballroom", venue: null, words: "weekly Mon and Fri 7p", links: ["https://www.mobtownballroom.com/"], starts: ["2026-10-23T19:00"], lastSeen: "2026-03-27", from: "record" },
    { title: "Baltimore Farmers' Market", venue: "Under the JFX", words: "weekly Sun 7a (except Jan-Mar)", links: ["https://www.farmersmarketbaltimore.org/", "javascript:alert(1)"], starts: ["2026-10-25T07:00"], lastSeen: "2026-10-18T16:00:00.000Z", from: "collation" },
    { title: "Lithuanian Hall", venue: null, words: "weekly Fri 5p", links: ["lithuanianhall.com"], starts: ["2026-10-23T17:00"], lastSeen: "2026-03-27", from: "record" },
    { title: "Friday social", venue: null, words: "weekly Fri 6p", links: ["instagram"], starts: ["2026-10-23T18:00"], lastSeen: "2026-03-27", from: "record" },
    { title: "The Board Room", venue: "Corner Team", words: "weekly Sat 10:30a", links: ["cornerteam.org"], starts: ["2026-10-24T10:30"], lastSeen: "2026-03-27", from: "record" },
  ];

  it("lists the weekend's standing happenings after sold out, one compact row each, in order of their start, for any reader", async () => {
    const issue = { ...V2, standing: STANDING };
    for (const operator of [true, false]) {
      const window = await open({ "GET /api/bmoretgif": () => ({ status: 200, body: STATE({ issue, operator }) }) });
      const doc = window.document;
      expect(doc.getElementById("sold-out")!.nextElementSibling!.id).toBe("standing");
      const rows = [...doc.querySelectorAll("#standing-list > li")];
      const seen = new Date("2026-10-18T16:00:00.000Z").toLocaleDateString([], { month: "short", day: "numeric" });
      expect(rows.map((li) => li.textContent)).toEqual([
        "Lithuanian Hall — weekly Fri 5p lithuanianhall.com (last seen Mar 27)",
        "Friday social — weekly Fri 6p instagram (last seen Mar 27)",
        "Mobtown Ballroom — weekly Mon and Fri 7p mobtownballroom.com (last seen Mar 27)",
        "Weekly Fri 8p magic show, Illusions Magic Bar — weekly Fri 8p (also Sat 3p and 8p) illusionsmagicbar.com (last seen Mar 27)",
        "The Board Room, Corner Team — weekly Sat 10:30a cornerteam.org (last seen Mar 27)",
        `Baltimore Farmers' Market, Under the JFX — weekly Sun 7a (except Jan-Mar) farmersmarketbaltimore.org · javascript:alert(1) (last seen ${seen})`,
        "Pop-up print sale — irregular (last seen Mar 27)",
      ]);
      // Only an http(s) address is a link, in a new tab; a bare host and a platform's word are the record's text.
      expect(rows.map((li) => [...li.querySelectorAll("a")].map((a) => [a.getAttribute("href"), a.getAttribute("target")]))).toEqual([[], [], [["https://www.mobtownballroom.com/", "_blank"]], [], [], [["https://www.farmersmarketbaltimore.org/", "_blank"]], []]);
      // No picture, no blurb, no card; the happenings line counts the cards alone.
      expect(doc.querySelectorAll("#standing .happening, #standing img, #standing .blurb")).toHaveLength(0);
      expect(doc.getElementById("assembled")!.textContent).toMatch(new RegExp(`\\b${V2.happenings.length} happenings`));
    }
    // None, or an issue from before the section: said so, as the runs and sold out say it.
    const none = await open({ "GET /api/bmoretgif": () => ({ status: 200, body: STATE({ issue: V2 }) }) });
    expect(none.document.getElementById("standing-list")!.textContent).toBe("None this weekend.");
  });

  it("shows the operator what was left out and why, as text, and hides it from a reader", async () => {
    const operator = await open({ "GET /api/bmoretgif": () => ({ status: 200, body: STATE({ issue: V2, operator: true }) }) });
    expect(operator.document.getElementById("left-out")!.hidden).toBe(false);
    const item = operator.document.querySelector("#excluded li")!;
    expect(item.textContent).toBe("Meetup <i>Night</i> — no curated source highlighted it (via Code Cards)");
    expect(item.querySelector("i")).toBeNull();
    // The judgment's own words under its reason (the owner's ask, 30 October): a wrong day's listing and its quote,
    // what there is to attend; and the page's own words for a reason the issue does not word.
    const judged = { ...V2, excluded: [
      { title: "Off the Page", reason: "wrong-day", why: "its curators list it for a day it is not held", detail: "listed by BmoreArt and Code Cards for a day it is not held: “Every Thursday, 6–9 pm”", start: "2026-10-23", sources: ["bmoreart", "cards"] },
      { title: "Shop hours", reason: "nothing-to-attend", why: "nothing to attend beyond the place being open", detail: "“Open Saturday 10–4”", start: "2026-10-24", sources: ["bmoreart"] },
      { title: "Unworded", reason: "nothing-to-attend", why: "", start: "2026-10-24", sources: ["bmoreart"] },
    ] };
    const tuned = await open({ "GET /api/bmoretgif": () => ({ status: 200, body: STATE({ issue: judged, operator: true }) }) });
    const lines = [...tuned.document.querySelectorAll("#excluded li")];
    expect(lines.map((li) => li.firstChild!.parentElement!.childNodes[1]!.textContent)).toEqual([" — its curators list it for a day it is not held", " — nothing to attend beyond the place being open", " — nothing to attend beyond the place being open"]);
    expect(lines.map((li) => li.querySelector(".evidence")?.textContent ?? null)).toEqual(["listed by BmoreArt and Code Cards for a day it is not held: “Every Thursday, 6–9 pm”", "“Open Saturday 10–4”", null]);
    const reader = await open({ "GET /api/bmoretgif": () => ({ status: 200, body: STATE({ issue: V2, operator: false }) }) });
    expect(reader.document.getElementById("left-out")!.hidden).toBe(true);
    expect(reader.document.querySelectorAll("#excluded li")).toHaveLength(0);
    expect(reader.document.querySelector("#sold-out-list .evidence")).toBeNull();
    // A v1 issue: no runs said so, nothing left out shown.
    const v1 = await open({ "GET /api/bmoretgif": () => ({ status: 200, body: STATE() }) });
    expect(v1.document.querySelector("#runs")!.textContent).toBe("None this weekend.");
    expect(v1.document.getElementById("left-out")!.hidden).toBe(true);
  });

  /** d8ed815: a questionable source's uncurated listings are one counted line per source, listed on demand, after the real exclusions. */
  it("collapses each source's uncurated listings into one counted line, its listings on demand, and keeps the real exclusions one a line", async () => {
    const uncurated = (title: string, sources: string[], extra = {}) => ({ title, reason: "uncurated", why: "no curated source highlighted it", start: "2026-10-24T18:00", sources, group: "uncurated", ...extra });
    const issue = { ...V2, excluded: [
      uncurated("Meetup one", ["cards"], { url: "https://cards.test/e/1" }),
      { title: "Weekly trivia", reason: "standing", why: "it happens every week", start: "2026-10-24T19:00", sources: ["bmoreart"] },
      uncurated("Shared night", ["cards", "bmoreart"]),
      uncurated("Meetup two", ["cards"], { id: "2026-10-24-two", registryId: 12, place: { name: "Hall", address: "1 Main St", mapsUrl: null } }),
      { title: "Far show", reason: "outside-city", why: "its place is outside Baltimore City", start: "2026-10-23T19:00", sources: ["cards"] },
      // An issue from before the group: its line as it always was.
      { title: "Older meetup", reason: "uncurated", why: "no curated source highlighted it", start: "2026-10-24T18:00", sources: ["cards"] },
    ] };
    const window = await open({ "GET /api/bmoretgif": () => ({ status: 200, body: STATE({ issue, operator: true }) }) });
    const top = [...window.document.querySelectorAll("#excluded > li")];
    expect(top.map((li) => (li.classList.contains("group") ? li.querySelector("summary")!.textContent : li.textContent))).toEqual([
      "Weekly trivia — it happens every week (via BmoreArt)",
      "Far show — its place is outside Baltimore City (via Code Cards)",
      "Older meetup — no curated source highlighted it (via Code Cards)",
      "Code Cards: 2 listings no curated source highlighted",
      "Code Cards, BmoreArt: 1 listing no curated source highlighted",
    ]);
    // Closed until asked; inside, each listing by its title, linked when it has an address, its place, and its include.
    const group = top[3]!.querySelector("details")!;
    expect(group.open).toBe(false);
    const inner = [...group.querySelectorAll("ul > li")];
    expect(inner).toHaveLength(2);
    expect(inner[0]!.textContent).toBe("Meetup one");
    expect(inner[0]!.querySelector("a")!.getAttribute("href")).toBe("https://cards.test/e/1");
    expect(inner[1]!.textContent).toMatch(/^Meetup two: Hall, 1 Main St/);
    expect(inner[1]!.querySelector(".include")).not.toBeNull();
    // A reader still sees none of it.
    const reader = await open({ "GET /api/bmoretgif": () => ({ status: 200, body: STATE({ issue, operator: false }) }) });
    expect(reader.document.querySelectorAll("#excluded li")).toHaveLength(0);
  });
});

describe("the operator's buttons", () => {
  const posted = () => asked.filter((a) => a.method === "POST").map((a) => [a.path, a.body ? JSON.parse(a.body) : undefined]);
  it("are shown to the operator and hidden from a reader; Publish waits for an assembled issue", async () => {
    const operator = await open({ "GET /api/bmoretgif": () => ({ status: 200, body: STATE({ operator: true }) }) });
    expect(operator.document.getElementById("actions")!.hidden).toBe(false);
    expect((operator.document.getElementById("publish") as HTMLButtonElement).disabled).toBe(false);
    const reader = await open({ "GET /api/bmoretgif": () => ({ status: 200, body: STATE({ operator: false }) }) });
    expect(reader.document.getElementById("actions")!.hidden).toBe(true);
    // The hosted copy has no buttons, whatever else its state says.
    const copy = await open({ "GET /api/bmoretgif": () => ({ status: 200, body: STATE({ mirror: true }) }) });
    expect(copy.document.getElementById("actions")!.hidden).toBe(true);
    const failed = await open({ "GET /api/bmoretgif": () => ({ status: 200, body: STATE({ latest: { ...STATE().latest, state: "failed", reason: "no source read" }, issue: null }) }) });
    expect((failed.document.getElementById("publish") as HTMLButtonElement).disabled).toBe(true);
    expect(failed.document.getElementById("state")!.textContent).toBe("The last assembly failed: no source read.");
  });

  /** Plan 87860cc, seam 2: a run set aside as degraded leaves the issue before it, and the page says whose it is. */
  it("says a later run was set aside and whose issue this is, and still offers it to publish", async () => {
    const degraded = { ...STATE().latest, id: 8, state: "degraded", reason: "read 5 of 13 sources, fewer than run 7's 13", counts: { read: 5, sources: 13 } };
    const window = await open({ "GET /api/bmoretgif": () => ({ status: 200, body: STATE({ operator: true, latest: degraded, issueRun: { id: 7, friday: "2026-10-23", finished: "x", read: 13, sources: 13 } }) }) });
    expect(window.document.getElementById("assembled")!.textContent).toMatch(/^The last run \(.+\) read 5 of 13 sources and was set aside; this is run 7's edition\.$/);
    expect((window.document.getElementById("publish") as HTMLButtonElement).disabled).toBe(false);
    expect(window.document.querySelectorAll("#happenings .happening")).toHaveLength(2);
    // The model's refusal said is not the sources': none fewer, so none named.
    expect(window.document.getElementById("run-chip")!.hidden).toBe(true);
  });

  /** Plan 2f92b11: run 27's shape, its checks refused 402 when the key's credits ran out, set aside; the line and the chip say so. */
  it("says a run the model refused was set aside, on its line and in the chip, to the operator", async () => {
    const reason = "the model refused 87 of 91 checks (402, credits depleted)";
    const refused = { ...STATE().latest, id: 27, state: "degraded", reason, counts: { read: 13, sources: 13 } };
    const body = (operator: boolean) => STATE({ operator, latest: refused, issueRun: { id: 26, friday: "2026-10-23", finished: "x", read: 13, sources: 13 } });
    const window = await open({ "GET /api/bmoretgif": () => ({ status: 200, body: body(true) }) });
    expect(window.document.getElementById("assembled")!.textContent).toMatch(/^The last run \(.+\) was set aside: the model refused 87 of 91 checks \(402, credits depleted\); this is run 26's edition\.$/);
    expect(window.document.getElementById("run-chip")!.hidden).toBe(false);
    expect(window.document.getElementById("run-chip")!.textContent).toBe(`Set aside: ${reason}`);
    // Beside a paced reason too, only the model's part.
    const both = await open({ "GET /api/bmoretgif": () => ({ status: 200, body: STATE({ operator: true, latest: { ...refused, reason: `paced: the day's read budget is spent (97 reads refused); ${reason}` } }) }) });
    expect(both.document.getElementById("run-chip")!.textContent).toBe(`Set aside: ${reason}`);
    const reader = await open({ "GET /api/bmoretgif": () => ({ status: 200, body: body(false) }) });
    expect(reader.document.getElementById("run-chip")!.hidden).toBe(true);
  });

  it("makes on a press, follows the run by its stage in the chip, and goes to Review when it is done", async () => {
    let gets = 0;
    const running = { running: true, why: "assemble", friday: "2026-10-23", startedAt: "x", stage: { name: "compose", done: 12, total: 137 } };
    const window = await open(
      {
        "GET /api/bmoretgif": () => {
          gets++;
          return { status: 200, body: STATE({ operator: true, ...(gets === 2 ? { status: running } : {}) }) };
        },
        "POST /api/bmoretgif/assemble": () => ({ status: 202, body: { started: true, runId: 9 } }),
      },
      "#make",
    );
    const doc = window.document;
    expect(doc.getElementById("run-chip")!.hidden).toBe(true);
    (doc.getElementById("run-start") as HTMLButtonElement).click();
    await settle(window);
    expect(posted()).toEqual([["/api/bmoretgif/assemble", { friday: "2026-10-23", fresh: false, pictures: "now", by: "operator:page" }]]);
    expect(doc.getElementById("state")!.textContent).toBe("Assembling the weekend of 2026-10-23…");
    expect(doc.getElementById("run-chip")!.textContent).toBe("Making Oct 23…");
    // The daemon says its stage, then that it is done: the page goes to Review.
    await new Promise((resolve) => window.setTimeout(resolve, 3_100));
    await settle(window);
    expect(doc.getElementById("run-chip")!.textContent).toBe("Making Oct 23 · compose 12/137");
    expect(doc.getElementById("run-progress")!.textContent).toBe("Making Oct 23 · compose 12/137");
    await new Promise((resolve) => window.setTimeout(resolve, 3_100));
    await settle(window);
    expect(doc.getElementById("run-chip")!.hidden).toBe(true);
    expect(window.location.hash).toBe("#review");
    expect(doc.getElementById("review")!.hidden).toBe(false);
    expect(doc.getElementById("run")!.hidden).toBe(true);
  }, 10_000);

  it("says a refusal as a reader should read it", async () => {
    const window = await open({
      "GET /api/bmoretgif": () => ({ status: 200, body: STATE() }),
      "POST /api/bmoretgif/2026-10-23/preview": () => ({ status: 403, body: { error: "forbidden" } }),
      "POST /api/bmoretgif/publish": () => ({ status: 503, body: { error: "not_configured", message: "the bridge is not configured" } }),
    });
    (window.document.getElementById("make-preview") as HTMLButtonElement).click();
    await settle(window);
    expect(window.document.getElementById("note")!.textContent).toBe("Previewing is for the owner only.");
    (window.document.getElementById("publish") as HTMLButtonElement).click();
    await settle(window);
    expect(window.document.getElementById("note")!.textContent).toBe("Publishing did not go: the bridge is not configured");
  });

  it("publishes the latest weekend and shows the doc and the PDF", async () => {
    const window = await open({
      "GET /api/bmoretgif": () => ({ status: 200, body: STATE() }),
      "POST /api/bmoretgif/publish": () => ({ status: 200, body: { friday: "2026-10-23", docUrl: "https://docs.google.com/document/d/abc", pdfUrl: "https://drive.google.com/file/d/def" } }),
    });
    expect(window.document.getElementById("published")!.hidden).toBe(true);
    (window.document.getElementById("publish") as HTMLButtonElement).click();
    await settle(window);
    expect(asked.at(-1)).toEqual({ path: "/api/bmoretgif/publish", method: "POST", body: JSON.stringify({ friday: "2026-10-23" }) });
    expect(window.document.getElementById("published")!.hidden).toBe(false);
    expect((window.document.getElementById("doc-link") as HTMLAnchorElement).href).toBe("https://docs.google.com/document/d/abc");
    expect((window.document.getElementById("pdf-link") as HTMLAnchorElement).href).toBe("https://drive.google.com/file/d/def");
  });
});

/** M40's editable stage (plans 63f5e3c, 9e332f5, 589b9a4): the owner's controls, posting to the edit routes. */
describe("the editable stage", () => {
  const DIR = "/Users/someone/data/bmoretgif/2026-10-23";
  const EDITABLE = {
    ...ISSUE,
    happenings: [
      {
        ...ISSUE.happenings[0]!,
        registryId: 11,
        image: { ...ISSUE.happenings[0]!.image!, path: `${DIR}/candidates/2026-10-23-opening-night-aaaaaaaaaaaa.jpg` },
        candidates: [
          { path: `${DIR}/candidates/2026-10-23-opening-night-aaaaaaaaaaaa.jpg`, width: 1000, height: 750, from: "primary", source: "primary" },
          { path: `${DIR}/candidates/2026-10-23-opening-night-bbbbbbbbbbbb.jpg`, width: 800, height: 600, from: "secondary", source: "bmoreart" },
          // Not a candidate's name: never put on an address.
          { path: `${DIR}/candidates/../Secret File.JPG`, width: 800, height: 600, from: "secondary", source: "bmoreart" },
        ],
        edited: { kinds: ["image", "prompt"], ids: [5, 6], sourceChanged: true, conflicts: [{ id: 4, kind: "section", why: '"later" is not a section' }] },
        preferences: [2],
      },
      { ...ISSUE.happenings[1]!, registryId: null, overrode: "uncurated" },
    ],
    excluded: [
      { id: "2026-10-24-trivia", registryId: 21, title: "Trivia", reason: "standing", why: "a standing happening", start: "2026-10-24T20:00", sources: ["bmoreart"] },
      { id: "2026-10-24-quiz", registryId: null, title: "Quiz", reason: "uncurated", why: "no curated source highlighted it", start: "2026-10-24T21:00", sources: ["bmoreart"], edited: { kinds: ["include"], ids: [9], pending: "included by you over: no curated source highlighted it; its card is built at the next assembly" } },
    ],
  };
  const EDITS = "/api/bmoretgif/2026-10-23/cards";
  const daemon = (more: Record<string, (body?: string) => { status: number; body: unknown }> = {}) => ({
    "GET /api/bmoretgif": () => ({ status: 200, body: STATE({ issue: EDITABLE, operator: true }) }),
    "GET /api/bmoretgif/2026-10-23/edits": () => ({ status: 200, body: { friday: "2026-10-23", edits: [{ id: 5, kind: "image" }, { id: 6, kind: "prompt" }, { id: 7, kind: "prompt" }] } }),
    "GET /api/bmoretgif/notes": () => ({ status: 200, body: { notes: [{ id: 3, stage: "description", text: "Name the artists.", from_edits: [6] }] } }),
    "GET /api/bmoretgif/preferences": () => ({ status: 200, body: { preferences: [{ id: 2, key_kind: "sponsor_host", key: "metrobmore.com", rule: "never-primary", value: null }, { id: 8, key_kind: "happening", key: "11", rule: "section", value: "multi-weekend" }] } }),
    ...more,
  });
  const posted = () => asked.filter((a) => a.method === "POST").map((a) => [a.path, a.body ? JSON.parse(a.body) : undefined]);
  const editorOf = (doc: Document, id: string) => doc.querySelector(`.editor[data-card="${id}"]`)!;

  it("shows the operator each card's editor and what was edited, and no reader, copy or older issue any of it", async () => {
    const window = await open(daemon());
    const doc = window.document;
    expect(doc.querySelectorAll("#happenings .editor")).toHaveLength(2);
    // The card itself stays as the doc prints it; its marks and editor sit beside it.
    expect([...doc.querySelector("#happenings .happening")!.children].map((c) => c.className)).toEqual(["picture", "blurb", "row1", "row2", "foot"]);
    expect(doc.querySelector('.marks[data-card="2026-10-23-opening-night"]')!.firstChild!.textContent).toBe(
      'edited: picture, prompt · source changed since your edit · not applied (section): "later" is not a section · by your "always" #2',
    );
    expect(doc.querySelector('.marks[data-card="2026-10-24-walk"]')!.textContent).toBe("included by you over: no curated source highlighted it");
    // The run 44–45 reasons in the page's words too, when included over them.
    for (const [overrode, words] of [["wrong-day", "its curators list it for a day it is not held"], ["nothing-to-attend", "nothing to attend beyond the place being open"], ["no-start-time", "no start time could be found for it this weekend"]] as const) {
      const over = await open({ ...daemon(), "GET /api/bmoretgif": () => ({ status: 200, body: STATE({ operator: true, issue: { ...EDITABLE, happenings: [EDITABLE.happenings[0], { ...EDITABLE.happenings[1], overrode }] } }) }) });
      expect(over.document.querySelector('.marks[data-card="2026-10-24-walk"]')!.textContent).toBe(`included by you over: ${words}`);
    }
    // The chosen picture is another file: its name on the address, so the cache does not show the old one.
    expect(doc.querySelector("#happenings img.picture")!.getAttribute("src")).toBe("/api/bmoretgif/images/2026-10-23/2026-10-23-opening-night.jpg?v=2026-10-23-opening-night-aaaaaaaaaaaa.jpg");
    const picks = [...editorOf(doc, "2026-10-23-opening-night").querySelectorAll(".candidate")];
    expect(picks.map((p) => [p.getAttribute("aria-pressed"), p.querySelector("img")!.getAttribute("src")])).toEqual([
      ["true", "/api/bmoretgif/images/2026-10-23/candidates/2026-10-23-opening-night-aaaaaaaaaaaa.jpg"],
      ["false", "/api/bmoretgif/images/2026-10-23/candidates/2026-10-23-opening-night-bbbbbbbbbbbb.jpg"],
    ]);
    expect(doc.getElementById("guidance")!.hidden).toBe(false);
    for (const over of [{ operator: false }, { mirror: true, operator: true }]) {
      const other = await open({ "GET /api/bmoretgif": () => ({ status: 200, body: STATE({ issue: EDITABLE, ...over }) }) });
      expect(other.document.querySelectorAll(".editor, .marks, .include, .undo")).toHaveLength(0);
      expect(other.document.getElementById("guidance")!.hidden).toBe(true);
    }
    const older = await open({ "GET /api/bmoretgif": () => ({ status: 200, body: STATE({ issue: ISSUE, operator: true }) }) });
    expect(older.document.querySelectorAll(".editor, .include")).toHaveLength(0);
  });

  it("posts the operator's instruction, then shows the issue as written and what was done other than asked", async () => {
    let loads = 0;
    const window = await open(
      daemon({
        "GET /api/bmoretgif": () => (loads++, { status: 200, body: STATE({ issue: EDITABLE, operator: true }) }),
        [`POST ${EDITS}/2026-10-23-opening-night/edits`]: () => ({ status: 200, body: { edit: { id: 10 }, card: {}, conflict: null, notes: ["its description was cut to 400 characters at a whole sentence"] } }),
      }),
    );
    const editor = editorOf(window.document, "2026-10-23-opening-night");
    (editor.querySelector("textarea") as HTMLTextAreaElement).value = "  shorter  ";
    (editor.querySelector(".prompt select") as HTMLSelectElement).value = "never-primary";
    (editor.querySelector(".prompt") as HTMLFormElement).dispatchEvent(new window.Event("submit", { cancelable: true }));
    await settle(window);
    expect(posted()).toEqual([[`${EDITS}/2026-10-23-opening-night/edits`, { kind: "prompt", prompt: "shorter", remember: { key_kind: "sponsor_host", rule: "never-primary" } }]]);
    expect(loads).toBe(2);
    expect(window.document.getElementById("note")!.textContent).toBe("Kept. Its description was cut to 400 characters at a whole sentence.");
  });

  it("says a refusal and its notes, and keeps the controls for another try", async () => {
    const window = await open(daemon({ [`POST ${EDITS}/2026-10-23-opening-night/edits`]: () => ({ status: 409, body: { error: "conflict", message: "nothing says it is free", notes: ["no image model is wired"] } }) }));
    const editor = editorOf(window.document, "2026-10-23-opening-night");
    (editor.querySelector("textarea") as HTMLTextAreaElement).value = "say it is free";
    (editor.querySelector(".prompt") as HTMLFormElement).dispatchEvent(new window.Event("submit", { cancelable: true }));
    await settle(window);
    expect(window.document.getElementById("note")!.textContent).toBe("Not kept: nothing says it is free (no image model is wired)");
    expect((editor.querySelector(".prompt button") as HTMLButtonElement).disabled).toBe(false);
  });

  it("moves a card to the standing happenings, always for this happening if asked, and says the daemon's refusal (card (g))", async () => {
    let answer = { status: 200, body: { edit: { id: 11 }, conflict: null } as unknown };
    const window = await open(daemon({ [`POST ${EDITS}/2026-10-23-opening-night/edits`]: () => answer }));
    const doc = window.document;
    const moving = editorOf(doc, "2026-10-23-opening-night");
    const [section, always] = [...moving.querySelectorAll(".control")[1]!.querySelectorAll("select")] as HTMLSelectElement[];
    expect([...section!.options].map((o) => [o.value, o.textContent])).toEqual([
      ["one-weekend", "one-weekend"],
      ["multi-weekend", "multi-weekend"],
      ["sold-out", "sold out"],
      ["standing", "standing happenings this weekend"],
    ]);
    section!.value = "standing";
    always!.value = "happening";
    (moving.querySelector(".section") as HTMLButtonElement).click();
    await settle(window);
    expect(posted()).toEqual([[`${EDITS}/2026-10-23-opening-night/edits`, { kind: "section", control: { section: "standing" }, remember: { key_kind: "happening", rule: "section", value: "standing" } }]]);
    // Until the daemon takes it, its refusal is said as any other.
    answer = { status: 400, body: { error: "bad_request", message: '"standing" is not a section' } };
    const again = editorOf(doc, "2026-10-23-opening-night");
    const [section2] = [...again.querySelectorAll(".control")[1]!.querySelectorAll("select")] as HTMLSelectElement[];
    section2!.value = "standing";
    (again.querySelector(".section") as HTMLButtonElement).click();
    await settle(window);
    expect(doc.getElementById("note")!.textContent).toContain('"standing" is not a section');
  });

  it("posts each control as the route takes it, and none that needs a registry row the card has not", async () => {
    const ok = () => ({ status: 200, body: { edit: { id: 10 }, conflict: null } });
    const window = await open(daemon({ [`POST ${EDITS}/2026-10-23-opening-night/edits`]: ok, [`POST ${EDITS}/2026-10-24-walk/edits`]: ok }));
    const doc = window.document;
    const editor = editorOf(doc, "2026-10-23-opening-night");
    (editor.querySelectorAll(".candidate")[1] as HTMLButtonElement).click();
    await settle(window);
    const out = editorOf(doc, "2026-10-23-opening-night");
    (out.querySelector(".exclude + select") as HTMLSelectElement).value = "venue";
    (out.querySelector(".exclude") as HTMLButtonElement).click();
    await settle(window);
    const moving = editorOf(doc, "2026-10-23-opening-night");
    const [section, always] = [...moving.querySelectorAll(".control")[1]!.querySelectorAll("select")] as HTMLSelectElement[];
    section!.value = "sold-out";
    always!.value = "happening";
    (moving.querySelector(".section") as HTMLButtonElement).click();
    await settle(window);
    expect(posted()).toEqual([
      [`${EDITS}/2026-10-23-opening-night/edits`, { kind: "image", control: { candidate: `${DIR}/candidates/2026-10-23-opening-night-bbbbbbbbbbbb.jpg` } }],
      [`${EDITS}/2026-10-23-opening-night/edits`, { kind: "exclude", remember: { key_kind: "venue", rule: "exclude" } }],
      [`${EDITS}/2026-10-23-opening-night/edits`, { kind: "section", control: { section: "sold-out" }, remember: { key_kind: "happening", rule: "section", value: "sold-out" } }],
    ]);
    // The walk's card has no registry row: no move, and no card to merge it into but the opening, which it cannot be.
    const walk = editorOf(doc, "2026-10-24-walk");
    expect((walk.querySelector(".section") as HTMLButtonElement).disabled).toBe(true);
    expect((walk.querySelector(".duplicate") as HTMLButtonElement).disabled).toBe(true);
    expect(walk.textContent).toContain("cannot be moved or merged");
    // The opening may be merged into nothing: the walk has no row.
    expect(editorOf(doc, "2026-10-23-opening-night").querySelector(".duplicate")).toBeNull();
  });

  it("undoes an edit, includes one left out, and shows an include waiting for the next assembly", async () => {
    const window = await open(
      daemon({
        "POST /api/bmoretgif/2026-10-23/edits/5/retire": () => ({ status: 200, body: { edit: { id: 5 } } }),
        [`POST ${EDITS}/2026-10-24-trivia/edits`]: () => ({ status: 200, body: { edit: { id: 11 }, conflict: null } }),
      }),
    );
    const doc = window.document;
    (doc.querySelector('.marks [data-edit="5"]') as HTMLButtonElement).click();
    await settle(window);
    expect(doc.getElementById("note")!.textContent).toBe("Edit #5 undone.");
    const [trivia, quiz] = [...doc.querySelectorAll("#excluded li")];
    expect(quiz!.textContent).toContain("— included by you over: no curated source highlighted it; its card is built at the next assembly");
    expect(quiz!.querySelector(".include")).toBeNull();
    expect(quiz!.querySelector('[data-edit="9"]')).not.toBeNull();
    (trivia!.querySelector(".include") as HTMLButtonElement).click();
    await settle(window);
    expect(posted()).toEqual([
      ["/api/bmoretgif/2026-10-23/edits/5/retire", undefined],
      [`${EDITS}/2026-10-24-trivia/edits`, { kind: "include" }],
    ]);
  });

  it("shows what the edits taught: this weekend's edits by kind, the notes to reword or retire, the rules to retire", async () => {
    const window = await open(
      daemon({
        "GET /api/bmoretgif/edits/trend": () => ({ status: 200, body: [{ friday: "2026-10-16", kind: "prompt", n: 6 }, { friday: "2026-10-23", kind: "prompt", n: 2 }, { friday: "2026-10-23", kind: "image", n: 1 }] }),
        "POST /api/bmoretgif/notes/3/reword": () => ({ status: 200, body: { note: { id: 4 }, retired: 3 } }),
        "POST /api/bmoretgif/preferences/8/retire": () => ({ status: 200, body: {} }),
      }),
      "#settings",
    );
    const doc = window.document;
    expect(doc.getElementById("edit-trend")!.textContent).toBe("This weekend: 3 edits (1 picture, 2 prompt). By weekend: 2026-10-16: 6 · 2026-10-23: 3.");
    expect([...doc.querySelectorAll("#preferences li")].map((li) => li.firstChild!.textContent)).toEqual(["#2 the sponsor metrobmore.com: never its page", "#8 the happening 11: always in multi-weekend"]);
    (doc.querySelector('#notes .reword[data-note="3"]') as HTMLButtonElement).click();
    const input = doc.querySelector("#notes input") as HTMLInputElement;
    expect(input.value).toBe("Name the artists.");
    input.value = "Name the artists, first.";
    (doc.querySelector("#notes input + button, #notes button") as HTMLButtonElement).click();
    await settle(window);
    (doc.querySelector('#preferences .retire[data-preference="8"]') as HTMLButtonElement).click();
    await settle(window);
    (doc.getElementById("distil") as HTMLButtonElement).click();
    await settle(window);
    expect(posted()).toEqual([
      ["/api/bmoretgif/notes/3/reword", { text: "Name the artists, first." }],
      ["/api/bmoretgif/preferences/8/retire", undefined],
      ["/api/bmoretgif/notes/distil", {}],
    ]);
    expect(doc.getElementById("note")!.textContent).toBe("Distilling the notes is not available yet.");
  });
});

/** Plans 289b728, d4ec37c: the owner starts a run, any weekend, some sources, fresh, pictures later; drafts listed. */
describe("start a run", () => {
  const RUN = { ...ISSUE, sources: [...ISSUE.sources, { id: "beat", label: "Baltimore Beat", url: "https://beat.test/", state: "ok" }] };
  const daemon = (more: Record<string, (body?: string) => { status: number; body: unknown }> = {}, issue: unknown = RUN) => ({
    "GET /api/bmoretgif": () => ({ status: 200, body: STATE({ issue, operator: true }) }),
    "GET /api/bmoretgif/2026-10-23/drafts": () => ({
      status: 200,
      body: { friday: "2026-10-23", drafts: [
        { runId: 9, sources: ["bmoreart"], fresh: false, pictures: "later", madeAt: "2026-10-25T11:00:00.000Z", promotedAt: null, counts: null, hasIssue: true },
        { runId: 8, sources: ["beat"], fresh: true, pictures: "now", madeAt: "2026-10-25T10:00:00.000Z", promotedAt: "2026-10-25T10:30:00.000Z", counts: null, hasIssue: true },
      ] },
    }),
    ...more,
  });
  const posted = () => asked.filter((a) => a.method === "POST").map((a) => [a.path, a.body ? JSON.parse(a.body) : undefined]);

  it("offers the operator this weekend, the next four and the eight before, and every source ticked; a reader none of it", async () => {
    const window = await open(daemon(), "#make");
    const doc = window.document;
    expect(doc.getElementById("run")!.hidden).toBe(false);
    // Every make reads fresh (c73c40a): no box for it.
    expect(doc.getElementById("run-fresh")).toBeNull();
    // The header's weekend, which Make makes (plan 40e2dc3).
    const weekends = [...doc.querySelectorAll("#friday option")].map((o) => [(o as HTMLOptionElement).value, o.textContent]);
    expect(weekends).toHaveLength(13);
    expect(weekends.slice(0, 2)).toEqual([["2026-10-23", "this weekend (Oct 23)"], ["2026-10-30", "the weekend of Oct 30"]]);
    expect(weekends.at(-1)).toEqual(["2026-08-28", "redo: the weekend of Aug 28"]);
    expect([...doc.querySelectorAll("#run-source-list input")].map((i) => [(i as HTMLInputElement).value, (i as HTMLInputElement).checked])).toEqual([["bmoreart", true], ["indivisible", true], ["beat", true]]);
    const reader = await open({ "GET /api/bmoretgif": () => ({ status: 200, body: STATE({ issue: RUN, operator: false }) }) }, "#make");
    expect(reader.document.getElementById("run")!.hidden).toBe(true);
    expect(reader.document.getElementById("shell")!.hidden).toBe(true);
  });

  it("starts a full run with no source list, and a run over some sources, fresh, pictures later, as a draft", async () => {
    let n = 11;
    const answers = daemon({ "POST /api/bmoretgif/assemble": (body) => ({ status: 202, body: { started: true, runId: ++n, draft: Boolean(JSON.parse(body!).sources) } }) });
    const first = await open(answers, "#make");
    (first.document.getElementById("run-start") as HTMLButtonElement).click();
    await settle(first);
    expect(first.document.getElementById("run-status")!.textContent).toBe("Run 12 started.");
    // One run at a time: Make waits for it.
    expect((first.document.getElementById("run-start") as HTMLButtonElement).disabled).toBe(true);
    const firstPosted = posted();
    const window = await open(answers, "#make");
    const doc = window.document;
    (doc.getElementById("friday") as HTMLSelectElement).value = "2026-10-30";
    (doc.querySelector('#run-source-list input[value="indivisible"]') as HTMLInputElement).checked = false;
    (doc.querySelector('#run-source-list input[value="beat"]') as HTMLInputElement).checked = false;
    (doc.querySelector('input[name="run-pictures"][value="later"]') as HTMLInputElement).checked = true;
    (doc.getElementById("run-start") as HTMLButtonElement).click();
    await settle(window);
    expect([...firstPosted, ...posted()]).toEqual([
      ["/api/bmoretgif/assemble", { friday: "2026-10-23", fresh: false, pictures: "now", by: "operator:page" }],
      ["/api/bmoretgif/assemble", { friday: "2026-10-30", sources: ["bmoreart"], fresh: false, pictures: "later", by: "operator:page" }],
    ]);
    expect(doc.getElementById("run-status")!.textContent).toBe("Run 13 started, as a draft beside the edition.");
    // None ticked: nothing asked.
    const none = await open(answers, "#make");
    for (const box of none.document.querySelectorAll("#run-source-list input")) (box as HTMLInputElement).checked = false;
    (none.document.getElementById("run-start") as HTMLButtonElement).click();
    await settle(none);
    expect(posted()).toHaveLength(0);
    expect(none.document.getElementById("run-status")!.textContent).toBe("Tick at least one source.");
    // The issue's own list, not the daemon's: shown, never saved, so no tick-all, handle, star or hint.
    expect(none.document.getElementById("run-all")!.hidden).toBe(true);
    expect(none.document.querySelectorAll("#run-source-list .handle, #run-source-list .star")).toHaveLength(0);
    expect(none.document.getElementById("run-order-hint")!.hidden).toBe(true);
  });

  it("says a run already going, and a refusal as the daemon gives it", async () => {
    const busy = await open(daemon({ "POST /api/bmoretgif/assemble": () => ({ status: 409, body: { error: "running" } }) }), "#make");
    (busy.document.getElementById("run-start") as HTMLButtonElement).click();
    await settle(busy);
    expect(busy.document.getElementById("run-status")!.textContent).toBe("A run is already going.");
    const refused = await open(daemon({ "POST /api/bmoretgif/assemble": () => ({ status: 400, body: { error: "bad_request", message: "the Friday is more than 4 weeks ahead" } }) }), "#make");
    (refused.document.getElementById("run-start") as HTMLButtonElement).click();
    await settle(refused);
    expect(refused.document.getElementById("run-status")!.textContent).toBe("Not started: the Friday is more than 4 weeks ahead");
  });

  it("lists the weekend's drafts, each to make the issue or to finish its pictures, and the issue's own pictures to finish", async () => {
    const window = await open(
      daemon(
        {
          "POST /api/bmoretgif/2026-10-23/drafts/9/promote": () => ({ status: 200, body: {} }),
          "POST /api/bmoretgif/2026-10-23/finish-pictures": () => ({ status: 202, body: { accepted: true } }),
        },
        { ...RUN, pictureStage: "later" },
      ),
      "#make",
    );
    const doc = window.document;
    const [nine, eight] = [...doc.querySelectorAll("#drafts li")];
    expect(nine!.firstChild!.textContent).toMatch(/^Run 9: BmoreArt, pictures later, /);
    // A trial version, to be made the issue (plan 40e2dc3).
    expect(nine!.querySelector(".promote")!.textContent).toBe("Use this one");
    expect(eight!.textContent).toMatch(/^Run 8: Baltimore Beat, .+ \(the edition now\)$/);
    expect(eight!.querySelector("button")).toBeNull();
    (nine!.querySelector(".finish") as HTMLButtonElement).click();
    await settle(window);
    (doc.querySelector('#drafts [data-draft="9"] .promote') as HTMLButtonElement).click();
    await settle(window);
    expect(doc.getElementById("finish-issue")!.hidden).toBe(false);
    (doc.getElementById("finish-issue") as HTMLButtonElement).click();
    await settle(window);
    expect(posted()).toEqual([
      ["/api/bmoretgif/2026-10-23/finish-pictures", { draft: 9, by: "operator:page" }],
      ["/api/bmoretgif/2026-10-23/drafts/9/promote", {}],
      ["/api/bmoretgif/2026-10-23/finish-pictures", { by: "operator:page" }],
    ]);
  });
});


/** Plan 40e2dc3, phase 3: Make → Review → Publish, and ⚙, for the owner; a reader sees the issue alone. */
describe("the shell", () => {
  const FLAGGED = {
    ...ISSUE,
    happenings: [
      { ...ISSUE.happenings[0]!, registryId: 11, flags: [{ kind: "check-unresolved", reason: "place: it moved", tried: ["check venue lookup"] }, { kind: "picture-drawn", reason: "no picture of it was to be had", tried: ["candidates", "sponsor"] }] },
      { ...ISSUE.happenings[1]!, registryId: 12 },
    ],
  };
  const operator = (more: Record<string, (body?: string) => { status: number; body: unknown }> = {}, issue: unknown = FLAGGED) => ({
    "GET /api/bmoretgif": () => ({ status: 200, body: STATE({ issue, operator: true }) }),
    ...more,
  });
  const posted = () => asked.filter((a) => a.method === "POST").map((a) => [a.path, a.body ? JSON.parse(a.body) : undefined]);
  const views = (doc: Document) => [...doc.querySelectorAll("main > [data-view]")].filter((v) => !(v as HTMLElement).hidden).map((v) => v.getAttribute("data-view"));

  it("shows the operator one view at a time by the address, Review when there is an issue and Make when there is none", async () => {
    const window = await open(operator());
    const doc = window.document;
    expect(doc.getElementById("shell")!.hidden).toBe(false);
    expect(views(doc)).toEqual(["review"]);
    expect([...doc.querySelectorAll("#shell a[aria-current]")].map((a) => a.textContent)).toEqual(["Review"]);
    for (const [hash, view] of [["#make", "make"], ["#publish", "publish"], ["#settings", "settings"], ["#nowhere", "review"]] as const) {
      window.location.hash = hash;
      window.dispatchEvent(new window.HashChangeEvent("hashchange"));
      expect(views(doc), hash).toEqual([view]);
    }
    const empty = await open(operator({}, null));
    expect(views(empty.document)).toEqual(["make"]);
    // Opened while a run goes: Make waits for it.
    const busy = await open({ "GET /api/bmoretgif": () => ({ status: 200, body: STATE({ issue: FLAGGED, operator: true, status: { running: true, why: "assemble", friday: "2026-10-23" } }) }) }, "#make");
    expect((busy.document.getElementById("run-start") as HTMLButtonElement).disabled).toBe(true);
    expect(busy.document.getElementById("run-chip")!.textContent).toBe("Making Oct 23…");
    // A reader: no shell, no chip, no "needs a look", whatever the address asks.
    const reader = await open({ "GET /api/bmoretgif": () => ({ status: 200, body: STATE({ issue: FLAGGED, operator: false, status: { running: true, why: "assemble", friday: "2026-10-23" } }) }) }, "#publish");
    expect(reader.document.getElementById("shell")!.hidden).toBe(true);
    expect(reader.document.getElementById("run-chip")!.hidden).toBe(true);
    expect(reader.document.getElementById("needs-look")!.hidden).toBe(true);
    expect(views(reader.document)).toEqual(["review"]);
  });

  /** Plan 3d9f028: a fixed row for the tool; the publication's head opens the issue; the page's state above the view. */
  it("keeps the tool in the shell, opens the issue with the publication's head, and says the page's state above the view", async () => {
    const window = await open(operator({}, FLAGGED));
    const doc = window.document;
    const shell = doc.getElementById("shell")!;
    expect(doc.body.firstElementChild).toBe(shell);
    expect(shell.querySelector("a.wordmark")!.getAttribute("href")).toBe("#review");
    expect(shell.querySelector("#friday")).not.toBeNull();
    expect(shell.querySelector("#run-chip")).not.toBeNull();
    // The h1 and tagline open the issue, after what needs a look, with its weekend and when it was assembled.
    const head = doc.querySelector("#review > header.masthead")!;
    expect([...head.children].map((c) => c.tagName.toLowerCase() + (c.id ? `#${c.id}` : ""))).toEqual(["h1", "p", "p#weekend", "p#assembled"]);
    expect(doc.getElementById("needs-look")!.compareDocumentPosition(head) & window.Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(head.compareDocumentPosition(doc.querySelector("#review > nav.contents")!) & window.Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The state and the notes are the page's, above whichever view is shown.
    for (const id of ["state", "note"]) expect(doc.getElementById(id)!.parentElement!.tagName).toBe("MAIN");
    const running = await open({ "GET /api/bmoretgif": () => ({ status: 200, body: STATE({ issue: FLAGGED, operator: true, status: { running: true, why: "assemble", friday: "2026-10-30" } }) }) }, "#make");
    expect(running.document.getElementById("state")!.textContent).toBe("Assembling the weekend of 2026-10-30…");
    expect(running.document.getElementById("assembled")!.textContent).toMatch(/^Assembled .+: 2 happenings\.$/);
  });

  /** Plan 3d9f028, item 3: no rule of the stylesheet's own may show what `hidden` hides (the chip, the shell). */
  it("hides whatever is hidden, before any rule of its own", () => {
    const css = readFileSync("src/ui/bmoretgif.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(css.trim().startsWith("[hidden] { display: none !important; }")).toBe(true);
  });

  /** Plan 3d9f028, item 4 (ab27e3b): who started the make, from its run's `startedBy`; nothing when it does not say. */
  it("says who started the issue's make when its run says it, and nothing when it does not", async () => {
    const line = async (issueRun: Record<string, unknown> | null, latest: Record<string, unknown> = {}) =>
      (await open({ "GET /api/bmoretgif": () => ({ status: 200, body: STATE({ operator: true, issueRun, latest: { ...STATE().latest, ...latest } }) }) })).document.getElementById("assembled")!.textContent;
    const run = (startedBy: unknown) => ({ id: 7, friday: "2026-10-23", finished: "x", read: 13, sources: 13, startedBy });
    expect(await line(run("manager"))).toMatch(/^Assembled .+ by the manager \(test\): 2 happenings\.$/);
    expect(await line(run("operator:page"))).toMatch(/^Assembled .+ by you \(page\): 2 happenings\.$/);
    expect(await line(run("operator:twin"))).toMatch(/^Assembled .+ by you \(twin\): 2 happenings\.$/);
    // The runs before the field (null), a word it does not know, or no run named: nothing said, never a guess; and the
    // latest run's row is not the issue's word, nor read as the copy's.
    for (const [issueRun, latest] of [[run(null), {}], [run("someone"), {}], [run("toString"), {}], [run(7), {}], [null, { started_by: "manager", startedBy: "manager" }]] as const) {
      const said = await line(issueRun, latest);
      expect(said).toMatch(/^Assembled .+: 2 happenings\.$/);
      expect(said).not.toMatch(/ by /);
    }
  });

  /** Plan f3b1b78: which issue this is, first in Review and Publish — its run, when assembled with the date, by whom. */
  it("opens Review and Publish with the issue's run, when it was assembled with the date, and who started it", async () => {
    // The page's own time zone, as the line's: weekday, month, day, then the time ("Fri Oct 23, 4:30 AM" in New York).
    const when = (iso: string) => `${new Date(iso).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" }).replace(",", "")}, ${new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
    expect(when(ISSUE.assembledAt)).toMatch(/^[A-Z][a-z]{2} [A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d{2}\s?[AP]M$/);
    const issueRun = { id: 51, friday: "2026-10-23", finished: "2026-10-23T08:31:40.000Z", read: 13, sources: 13, startedBy: "manager" };
    const window = await open({ "GET /api/bmoretgif": () => ({ status: 200, body: STATE({ operator: true, issueRun }) }) });
    const doc = window.document;
    const said = `Run 51, assembled ${when(ISSUE.assembledAt)} by the manager (test); 2 happenings`;
    for (const id of ["review-version", "publish-version"]) {
      expect(doc.getElementById(id)!.hidden, id).toBe(false);
      expect(doc.getElementById(id)!.textContent, id).toBe(said);
    }
    // First in each view, above the gap cards and the heading.
    expect(doc.getElementById("review")!.firstElementChild!.id).toBe("review-version");
    expect(doc.getElementById("publishing")!.firstElementChild!.id).toBe("publish-version");
    // The masthead's own line keeps its words, with the date now too.
    expect(doc.getElementById("assembled")!.textContent).toBe(`Assembled ${when(STATE().latest.finished)} by the manager (test): 2 happenings.`);
    // A run set aside since: its sentence follows; no run named and no time: "A run", and no "assembled".
    const degraded = { ...STATE().latest, id: 52, state: "degraded", finished: "2026-10-23T19:47:04.000Z", reason: "read 5 of 13", counts: { read: 5, sources: 13 } };
    const aside = await open({ "GET /api/bmoretgif": () => ({ status: 200, body: STATE({ operator: true, issueRun, latest: degraded }) }) });
    expect(aside.document.getElementById("review-version")!.textContent).toBe(`${said}. The last run (${when(degraded.finished)}) read 5 of 13 sources and was set aside; this is run 51's edition.`);
    const bare = await open({ "GET /api/bmoretgif": () => ({ status: 200, body: STATE({ issue: { ...ISSUE, assembledAt: undefined }, latest: { ...STATE().latest, finished: null } }) }) });
    expect(bare.document.getElementById("review-version")!.textContent).toBe("A run; 2 happenings");
    // No issue: no line.
    const none = await open({ "GET /api/bmoretgif": () => ({ status: 200, body: STATE({ issue: null }) }) });
    expect(none.document.getElementById("review-version")!.hidden).toBe(true);
    expect(none.document.getElementById("publish-version")!.textContent).toBe("");
  });

  /** Plan 08259fa (3): the three steps read in order — Review ends with the way to Publish; the daemon's page publishes. */
  it("ends Review with a link to Publish for the operator, none for a reader, and says nothing of where to publish", async () => {
    const window = await open({ "GET /api/bmoretgif": () => ({ status: 200, body: STATE({ operator: true }) }) });
    const doc = window.document;
    const next = doc.getElementById("review-next")!;
    expect(next.hidden).toBe(false);
    expect(doc.getElementById("review")!.lastElementChild).toBe(next);
    expect([next.textContent, next.querySelector("a")!.getAttribute("href")]).toEqual(["Next: Publish", "#publish"]);
    expect(doc.getElementById("publish-where")!.hidden).toBe(true);
    window.location.hash = "#publish";
    window.dispatchEvent(new window.HashChangeEvent("hashchange"));
    await settle(window);
    expect(doc.getElementById("publishing")!.hidden).toBe(false);
    expect(doc.getElementById("review")!.hidden).toBe(true);
    const reader = await open({ "GET /api/bmoretgif": () => ({ status: 200, body: STATE({ operator: false }) }) });
    expect(reader.document.getElementById("review-next")!.hidden).toBe(true);
  });

  it("puts what needs a look first, each flag with why and what was tried, and says so when nothing does", async () => {
    const window = await open(operator());
    const doc = window.document;
    expect(doc.getElementById("needs-look")!.hidden).toBe(false);
    expect(doc.getElementById("needs-look-h")!.textContent).toBe("1 needs a look");
    const item = doc.querySelector('#flagged > li[data-card="2026-10-23-opening-night"]')!;
    expect(item.querySelector("a")!.textContent).toBe("Opening <b>night</b>");
    expect(item.querySelector("a")!.getAttribute("href")).toBe("#h-2026-10-23-opening-night");
    // A drawing is the pipeline's gap, said apart (plan 55590a9): only what the owner can act on is listed.
    expect([...item.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["the check could not fix it: place: it moved (tried: check venue lookup)"]);
    expect(item.querySelector("b")).toBeNull();
    // A note is shown under its card, never counted as needing a look (run 21's ruling J).
    const noted = { ...FLAGGED, happenings: [FLAGGED.happenings[0]!, { ...FLAGGED.happenings[1]!, notes: [{ kind: "merged", reason: "a festival's parts are joined to it", tried: [] }] }] };
    const withNote = await open(operator({}, noted));
    expect(withNote.document.getElementById("needs-look-h")!.textContent).toBe("1 needs a look");
    expect(withNote.document.querySelector('.marks[data-card="2026-10-24-walk"]')!.textContent).toBe("merged: a festival's parts are joined to it");
    // Plan 55590a9: cards whose only flags are a drawing or no own page are not counted; their numbers on a line apart.
    const gappy = {
      ...FLAGGED,
      happenings: [
        FLAGGED.happenings[0]!,
        { ...FLAGGED.happenings[1]!, flags: [{ kind: "picture-drawn", reason: "none", tried: [] }, { kind: "no-own-page", reason: "its curator's listing is its main link", tried: ["own-page search"] }] },
      ],
    };
    // Plan 90d8eab: a poster in place of a picture is a gap too, said apart from a drawing.
    const postered = await open(operator({}, { ...gappy, happenings: [gappy.happenings[0]!, { ...gappy.happenings[1]!, flags: [{ kind: "picture-poster", reason: "no picture of it was to be had", tried: [] }, { kind: "no-own-page", reason: "its curator's listing is its main link", tried: ["own-page search"] }] }] }));
    expect(postered.document.getElementById("gaps")!.textContent).toBe("1 drawn, 1 postered, 1 without an own page: the pipeline's open gaps");
    expect(postered.document.getElementById("needs-look-h")!.textContent).toBe("1 needs a look");
    (postered.document.querySelector('#gaps a[data-gap="picture-poster"]') as HTMLAnchorElement).click();
    expect([...postered.document.querySelectorAll("#gap-cards a")].map((a) => a.textContent)).toEqual(["Harbor walk"]);
    const gaps = await open(operator({}, gappy));
    const gd = gaps.document;
    expect(gd.getElementById("needs-look-h")!.textContent).toBe("1 needs a look");
    expect(gd.getElementById("gaps")!.textContent).toBe("2 drawn, 1 without an own page: the pipeline's open gaps");
    expect(gd.getElementById("gap-cards")!.hidden).toBe(true);
    (gd.querySelector('#gaps a[data-gap="picture-drawn"]') as HTMLAnchorElement).click();
    expect(gd.getElementById("gap-cards")!.hidden).toBe(false);
    expect([...gd.querySelectorAll("#gap-cards a")].map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["Opening <b>night</b>", "#h-2026-10-23-opening-night"],
      ["Harbor walk", "#h-2026-10-24-walk"],
    ]);
    (gd.querySelector('#gaps a[data-gap="no-own-page"]') as HTMLAnchorElement).click();
    expect([...gd.querySelectorAll("#gap-cards a")].map((a) => a.textContent)).toEqual(["Harbor walk"]);
    // The same number again: the list closes.
    (gd.querySelector('#gaps a[data-gap="no-own-page"]') as HTMLAnchorElement).click();
    expect(gd.getElementById("gap-cards")!.hidden).toBe(true);
    const clean = await open(operator({}, ISSUE));
    expect(clean.document.getElementById("needs-look-h")!.textContent).toBe("nothing needs a look");
    // Every kind check.ts raises has its words here.
    for (const kind of FLAG_KINDS) expect(APP, kind).toMatch(new RegExp(`(^|\\s)"?${kind}"?: "`, "m"));
    expect(clean.document.querySelectorAll("#flagged li")).toHaveLength(0);
    expect(clean.document.getElementById("gaps")!.hidden).toBe(true);
  });

  it("opens a card's controls when the card is tapped, never when one of its links is", async () => {
    const window = await open(operator());
    const doc = window.document;
    const made = doc.getElementById("h-2026-10-23-opening-night")!;
    const box = doc.querySelector('.editor[data-card="2026-10-23-opening-night"]') as HTMLDetailsElement;
    expect(box.hidden).toBe(true);
    (made.querySelector(".row1 a") as HTMLAnchorElement).dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(box.hidden).toBe(true);
    (made.querySelector(".blurb") as HTMLElement).click();
    expect([box.hidden, box.open, made.getAttribute("aria-expanded")]).toEqual([false, true, "true"]);
    made.click();
    expect([box.hidden, made.getAttribute("aria-expanded")]).toEqual([true, "false"]);
    made.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter" }));
    expect(box.hidden).toBe(false);
  });

  it("shows the weekend chosen in the header, and says when it has no issue here yet", async () => {
    const window = await open(operator({ "GET /api/bmoretgif/2026-10-30/drafts": () => ({ status: 200, body: { drafts: [] } }) }));
    const doc = window.document;
    const select = doc.getElementById("friday") as HTMLSelectElement;
    expect(select.value).toBe("2026-10-23");
    select.value = "2026-10-30";
    select.dispatchEvent(new window.Event("change"));
    await settle(window);
    expect(asked.map((a) => `${a.method} ${a.path}`)).toEqual(expect.arrayContaining(["GET /api/bmoretgif?friday=2026-10-30", "GET /api/bmoretgif/2026-10-30/drafts"]));
    // A daemon that answers another weekend's issue: none of it shown as this one's.
    expect(doc.getElementById("state")!.textContent).toBe("No edition of the weekend of 2026-10-30 here yet.");
    expect(doc.getElementById("weekend")!.textContent).toBe("Friday, October 30 – Sunday, November 1, 2026");
    expect(doc.querySelectorAll("#happenings .happening")).toHaveLength(0);
    expect((doc.getElementById("publish") as HTMLButtonElement).disabled).toBe(true);
    // As the daemon answers a weekend with no run (86e2dec): its nulls, said the same; and back to one with an issue.
    const nulls = await open(
      operator({
        "GET /api/bmoretgif?friday=2026-10-30": () => ({ status: 200, body: STATE({ operator: true, issue: null, latest: null, issueRun: null }) }),
        "GET /api/bmoretgif/2026-10-30/drafts": () => ({ status: 200, body: { drafts: [] } }),
      }),
    );
    const picker = nulls.document.getElementById("friday") as HTMLSelectElement;
    picker.value = "2026-10-30";
    picker.dispatchEvent(new nulls.Event("change"));
    await settle(nulls);
    expect(nulls.document.getElementById("state")!.textContent).toBe("No edition of the weekend of 2026-10-30 here yet.");
    expect(nulls.document.getElementById("needs-look")!.hidden).toBe(true);
    picker.value = "2026-10-23";
    picker.dispatchEvent(new nulls.Event("change"));
    await settle(nulls);
    expect(nulls.document.querySelectorAll("#happenings .happening")).toHaveLength(2);
    expect(nulls.document.getElementById("needs-look-h")!.textContent).toBe("1 needs a look");
  });

  it("publishes the weekend's published issue to the web once its preview is current, follows the deploy, and says where it stands (plan 5c7455f)", async () => {
    const PREVIEW = (current = true) => ({ status: 200, body: { friday: "2026-10-23", preview: { n: 3, at: "2026-10-25T17:05:00.000Z", pages: 1, issueHash: "h", published: "2026-10-25T18:00:00.000Z", current } } });
    const PUBLISHES = (n = 3) => ({ status: 200, body: { publishes: [{ id: 2, friday: "2026-10-23", at: "2026-10-25T18:00:00.000Z", doc_url: "https://docs.google.com/document/d/a", pdf_url: "https://drive.google.com/file/d/p", issue_hash: "h", preview_n: n }, { id: 1, friday: "2026-10-23", at: "2026-10-24T12:00:00.000Z", doc_url: "https://docs.google.com/document/d/z", pdf_url: "https://drive.google.com/file/d/z", issue_hash: "g", preview_n: 2 }] } });
    let onWeb: { status: number; body: unknown } = { status: 200, body: { at: null, url: null, version: null, running: false, failed: null } };
    const stateBody = (running: boolean) => STATE({ issue: FLAGGED, operator: true, ...(running ? { status: { running: true, why: "web", friday: "2026-10-23", startedAt: "x" } } : {}) });
    let deploying = false;
    const window = await open(
      operator({
        "GET /api/bmoretgif": () => ({ status: 200, body: stateBody(deploying) }),
        "GET /api/bmoretgif/2026-10-23/preview": () => PREVIEW(),
        "GET /api/bmoretgif/publishes": () => PUBLISHES(),
        "GET /api/bmoretgif/2026-10-23/web": () => onWeb,
        "POST /api/bmoretgif/2026-10-23/web": () => ((deploying = true), { status: 202, body: { started: true } }),
      }),
      "#publish",
    );
    const doc = window.document;
    const button = doc.getElementById("publish-web") as HTMLButtonElement;
    expect([button.disabled, doc.getElementById("publish-web-why")!.hidden]).toEqual([false, true]);
    expect(doc.getElementById("web-state")!.textContent).toBe("Not on the web yet.");
    button.click();
    await settle(window);
    expect(posted()).toEqual([["/api/bmoretgif/2026-10-23/web", { by: "operator:page" }]]);
    expect(button.disabled).toBe(true);
    expect(doc.getElementById("run-chip")!.textContent).toBe("Publishing to the web Oct 23…");
    // The page's status line too.
    expect(doc.getElementById("state")!.textContent).toBe("Publishing the weekend of 2026-10-23 to the web…");
    expect(doc.getElementById("web-state")!.textContent).toBe("Publishing to the web…");
    // The deploy over: where it stands, read again.
    deploying = false;
    onWeb = { status: 200, body: { at: "2026-10-25T19:00:00.000Z", url: "https://tgif.example.org/2026-10-23", version: "v1", running: false, failed: null } };
    await new Promise((resolve) => window.setTimeout(resolve, 3100));
    await settle(window);
    const line = doc.getElementById("web-state")!;
    expect(line.textContent).toMatch(/^On the web since .+: tgif\.example\.org\/2026-10-23$/);
    expect(line.querySelector("a")!.getAttribute("href")).toBe("https://tgif.example.org/2026-10-23");
    expect(button.disabled).toBe(false);
  }, 10_000);

  it("keeps Publish to the web until the published preview is current, and says a failed deploy first", async () => {
    const at = (more: Record<string, (body?: string) => { status: number; body: unknown }>) =>
      open(operator({ "GET /api/bmoretgif/2026-10-23/web": () => ({ status: 200, body: { at: "2026-10-25T19:00:00.000Z", url: "https://tgif.example.org/2026-10-23", version: "v1", running: false, failed: { at: "2026-10-26T09:00:00.000Z", msg: "firebase deploy exited 2." } } }), ...more }), "#publish");
    const preview = (current: boolean) => () => ({ status: 200, body: { friday: "2026-10-23", preview: { n: 3, at: "2026-10-25T17:05:00.000Z", pages: 1, issueHash: "h", published: null, current } } });
    const publishes = (n: number, pdf = "https://drive.google.com/file/d/p") => () => ({ status: 200, body: { publishes: [{ id: 2, friday: "2026-10-23", at: "2026-10-25T18:00:00.000Z", doc_url: null, pdf_url: pdf, issue_hash: "h", preview_n: n }] } });
    const why = (doc: Document) => [(doc.getElementById("publish-web") as HTMLButtonElement).disabled, doc.getElementById("publish-web-why")!.textContent];
    // Not published to Drive; a PDF that is no address; an older preview published; the preview changed since.
    expect(why((await at({ "GET /api/bmoretgif/2026-10-23/preview": preview(true) })).document)).toEqual([true, "after Publish to Drive"]);
    expect(why((await at({ "GET /api/bmoretgif/2026-10-23/preview": preview(true), "GET /api/bmoretgif/publishes": publishes(3, "javascript:alert(1)") })).document)).toEqual([true, "after Publish to Drive"]);
    expect(why((await at({ "GET /api/bmoretgif/2026-10-23/preview": preview(true), "GET /api/bmoretgif/publishes": publishes(2) })).document)).toEqual([true, "after a current preview is published to Drive"]);
    const changed = await at({ "GET /api/bmoretgif/2026-10-23/preview": preview(false), "GET /api/bmoretgif/publishes": publishes(3) });
    expect(why(changed.document)).toEqual([true, "after a current preview is published to Drive"]);
    // A failure newer than the last deploy: said first, the live one after it.
    expect(changed.document.getElementById("web-state")!.textContent).toMatch(/^The last publish to the web, .+, failed: firebase deploy exited 2\. On the web since .+: tgif\.example\.org\/2026-10-23$/);
    // A failure older than the live deploy: not said.
    const healed = await open(operator({ "GET /api/bmoretgif/2026-10-23/web": () => ({ status: 200, body: { at: "2026-10-26T19:00:00.000Z", url: "https://tgif.example.org/2026-10-23", version: "v2", running: false, failed: { at: "2026-10-26T09:00:00.000Z", msg: "firebase deploy exited 2." } } }) }), "#publish");
    expect(healed.document.getElementById("web-state")!.textContent).toMatch(/^On the web since /);
    // A refusal said as any other.
    const refused = await at({ "GET /api/bmoretgif/2026-10-23/preview": preview(true), "GET /api/bmoretgif/publishes": publishes(3), "POST /api/bmoretgif/2026-10-23/web": () => ({ status: 409, body: { error: "conflict", message: "the newest published preview is not of the edition as it is" } }) });
    (refused.document.getElementById("publish-web") as HTMLButtonElement).click();
    await settle(refused);
    expect(refused.document.getElementById("note")!.textContent).toBe("Publishing to the web did not go: the newest published preview is not of the edition as it is");
  });

  it("says nothing of where cards are edited on the mini's own page, where they open on a tap (plan 1a65511)", async () => {
    for (const who of [true, false]) {
      const window = await open({ "GET /api/bmoretgif": () => ({ status: 200, body: STATE({ operator: who }) }) }, "#review");
      expect(window.document.getElementById("review-where")!.hidden).toBe(true);
    }
  });

  it("shows the preview's pages, whether they are of the issue as it is, what was published, and makes another", async () => {
    let previews = 0;
    const window = await open(
      operator({
        "GET /api/bmoretgif/2026-10-23/preview": () => (previews++, { status: 200, body: { friday: "2026-10-23", preview: { n: 3, at: "2026-10-25T17:05:00.000Z", pages: 2, issueHash: "h", published: null, current: previews === 1 } } }),
        "GET /api/bmoretgif/publishes": () => ({ status: 200, body: { publishes: [{ id: 1, friday: "2026-10-23", at: "2026-10-24T12:00:00.000Z", doc_url: "https://docs.google.com/document/d/a", pdf_url: "javascript:alert(1)", issue_hash: "g", preview_n: 2 }] } }),
        "POST /api/bmoretgif/2026-10-23/preview": () => ({ status: 202, body: { started: true, friday: "2026-10-23" } }),
      }),
      "#publish",
    );
    const doc = window.document;
    expect(asked.map((a) => `${a.method} ${a.path}`)).toEqual(expect.arrayContaining(["GET /api/bmoretgif/2026-10-23/preview", "GET /api/bmoretgif/publishes?friday=2026-10-23"]));
    expect(doc.getElementById("preview-state")!.textContent).toMatch(/^Preview 3, made .+: 2 pages\. It is of the edition as it is now\.$/);
    expect([...doc.querySelectorAll("#pages img")].map((i) => [i.getAttribute("src"), i.getAttribute("alt")])).toEqual([
      ["/api/bmoretgif/2026-10-23/preview/pages/1.jpg?n=3", "Page 1"],
      ["/api/bmoretgif/2026-10-23/preview/pages/2.jpg?n=3", "Page 2"],
    ]);
    const published = doc.querySelector("#history li")!;
    expect(published.textContent).toMatch(/: the doc · the PDF \(preview 2\)$/);
    // Only an http(s) address is a link.
    expect([...published.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual(["https://docs.google.com/document/d/a"]);
    (doc.getElementById("make-preview") as HTMLButtonElement).click();
    await settle(window);
    expect(posted()).toEqual([["/api/bmoretgif/2026-10-23/preview", { by: "operator:page" }]]);
    expect(doc.getElementById("run-chip")!.textContent).toBe("Previewing Oct 23 · lay out");
    expect((doc.getElementById("make-preview") as HTMLButtonElement).disabled).toBe(true);
    // Another view and back: the preview asked again, now of an issue changed since.
    window.location.hash = "#review";
    window.dispatchEvent(new window.HashChangeEvent("hashchange"));
    window.location.hash = "#publish";
    window.dispatchEvent(new window.HashChangeEvent("hashchange"));
    await settle(window);
    expect(doc.getElementById("preview-state")!.textContent).toMatch(/The edition has changed since: make another to see it as it is\.$/);
    const none = await open(operator({ "GET /api/bmoretgif/2026-10-23/preview": () => ({ status: 404, body: { error: "no_preview" } }) }), "#publish");
    expect(none.document.getElementById("preview-state")!.textContent).toBe("No preview of this weekend yet: make one to see its pages as they will print.");
    expect(none.document.querySelectorAll("#pages img")).toHaveLength(0);
  });

  it("says a preview that failed, first, beside the no-preview or the older preview's sentence (plan 99b79c6)", async () => {
    const FAILED = { at: "2026-11-06T00:48:34.000Z", msg: "2026-11-06 (preview): Drive answered 403" };
    const preview = (answer: { status: number; body: unknown }) => operator({ "GET /api/bmoretgif/2026-10-23/preview": () => answer });
    const stateOf = async (answer: { status: number; body: unknown }) => (await open(preview(answer), "#publish")).document.getElementById("preview-state")!.textContent;
    // Tonight's case: no preview at all, the 404's body carrying the failure.
    expect(await stateOf({ status: 404, body: { error: "no_preview", message: "there is no preview of 2026-10-23", failed: FAILED } })).toMatch(
      /^The last preview, .+, failed: 2026-11-06 \(preview\): Drive answered 403\. No preview of this weekend yet: make one to see its pages as they will print\.$/,
    );
    // A failure newer than an older preview: both said, the failure first, its pages still shown.
    const older = await open(preview({ status: 200, body: { friday: "2026-10-23", preview: { n: 2, at: "2026-10-25T17:05:00.000Z", pages: 1, issueHash: "h", published: null, current: false }, failed: { ...FAILED, msg: "Drive answered 403." } } }), "#publish");
    expect(older.document.getElementById("preview-state")!.textContent).toMatch(/^The last preview, .+, failed: Drive answered 403\. Preview 2, made .+: 1 page\. The edition has changed since/);
    expect(older.document.querySelectorAll("#pages img")).toHaveLength(1);
    // null, a failure without a message, or another 404's body: nothing said of a failure.
    expect(await stateOf({ status: 200, body: { friday: "2026-10-23", preview: { n: 3, at: "2026-10-25T17:05:00.000Z", pages: 0, issueHash: "h", published: null, current: true }, failed: null } })).toMatch(/^Preview 3, made /);
    expect(await stateOf({ status: 404, body: { error: "no_preview", failed: { at: FAILED.at, msg: " " } } })).toMatch(/^No preview of this weekend yet/);
    expect(await stateOf({ status: 404, body: { error: "no_issue", failed: FAILED } })).toMatch(/^No preview of this weekend yet/);
    expect(await stateOf({ status: 500, body: { error: "no_preview", failed: FAILED } })).toMatch(/^No preview of this weekend yet/);
    expect(await stateOf({ status: 404, body: { error: "no_preview", failed: { at: FAILED.at, msg: 403 } } })).toMatch(/^No preview of this weekend yet/);
    // A failure without its time still says it failed.
    expect(await stateOf({ status: 404, body: { error: "no_preview", failed: { msg: "Drive answered 403" } } })).toMatch(/^The last preview, at a time not given, failed: Drive answered 403\. No preview/);
  });

  it("lists the sources under ⚙, the ones in trouble first, with how far each is curated", async () => {
    const issue = { ...ISSUE, sources: [...ISSUE.sources, { id: "cards", label: "Code Cards", url: "https://cards.test/", state: "empty", curated: "questionable" }] };
    const window = await open(
      { "GET /api/bmoretgif": () => ({ status: 200, body: STATE({ issue, operator: true, sources: [{ id: "bmoreart", label: "BmoreArt" }, { id: "indivisible", label: "Indivisible" }, { id: "cards", label: "Code Cards" }, { id: "beat", label: "Baltimore Beat" }] }) }) },
      "#settings",
    );
    const rows = [...window.document.querySelectorAll("#source-health li")].map((li) => li.textContent);
    expect(rows).toEqual(["Indivisible — could not be read", "Baltimore Beat — not in this edition", "BmoreArt — read", "Code Cards — read; nothing for this weekend, not curated per item"]);
  });
});

/** Plan 70d0de9: "how this issue was made", the shown run's counts as six steps; run 36's counts the fixture (read-only from its row). */
describe("how this issue was made", () => {
  const RUN_36 = JSON.parse(readFileSync("test/fixtures/bmoretgif/run-36-counts.json", "utf8")) as Record<string, unknown>;
  type Steps = { step: string; lines: string[] }[];
  const stepsOf = async (counts: unknown): Promise<Steps> => {
    const window = await open({});
    return JSON.parse(JSON.stringify((window as unknown as { madeSteps: (c: unknown) => Steps }).madeSteps(counts)));
  };

  it("says run 36 as its six steps, one fact a line", async () => {
    expect(await stepsOf(RUN_36)).toEqual([
      { step: "gather", lines: ["13 sources: 13 read", "193 listings for the weekend", "page reads: 226 made and 3 stopped by their host", "newsletter links: 25 unwrapped"] },
      {
        step: "collate and dedup",
        lines: [
          "duplicates: 2 listings joined by a shared page and 57 blocks judged",
          "87 happenings in the edition",
          "in it: 4 multi-weekend and 6 sold out",
          "left out: 30 with no curated source, 4 standing, 4 exhibitions opened before the weekend, 5 over before Friday evening, 4 with no start time, 17 outside the city and 3 with no place",
        ],
      },
      {
        step: "enrich",
        lines: [
          "46 own pages found in 60 reads: 18 on the sponsor's site and 19 on a ticketing or events platform",
          "pages read: 35 curators' detail pages and 30 ticket pages",
          "87 places found in 110 lookups, 1 failed",
          "descriptions: 78 written from searched sources, 7 from the curator's words and 18 asked again to fit",
          "start times: 2 found by search, 49 read from own pages' dates and 3 runs found reaching another weekend",
          "trailers: 16 found and 41 searched for",
          "14 ticket companions",
        ],
      },
      {
        step: "pictures",
        lines: [
          "88 pictures: 14 cropped, 21 edited and 28 drawn",
          "gathered before a drawing: 1 from the sponsor's site, 1 from the page's picture for sharing and 12 by search",
          "pictures taken: 7 from a performer search, 3 from a trailer and 2 from the check's page",
          "searches: 51 for pictures and 17 for performers",
          "candidates passed over: 11 refused, 47 too small, 21 strips and 31 not decodable",
          "6 edits rejected",
        ],
      },
      {
        step: "check",
        lines: [
          "103 cards checked",
          "fixed: primary-searched 14, description 7, description-curator 7, primary 7, picture-gathered 4, place-primary 3, times-primary 2, description-place 1, outside-city-said 1, picture 1, picture-drawn 1, times 1",
          "flagged: no-own-page 37, picture-drawn 25, check-unresolved 3",
          "noted: merged 2, time-search-only 2",
        ],
      },
      {
        step: "model usage",
        lines: [
          "ask · openai/gpt-6-luna: 225 calls, 258,684 tokens in, 15,773 out (48,236 thinking), 24 min",
          "image · gemini-3.1-flash-image: 32 calls, 6,803 tokens in, 42,383 out (1 failed), 4 min",
          "describe · gemini-2.5-flash: 109 calls, 93,536 tokens in, 10,838 out, 15 min",
          "check · openai/gpt-6-luna: 97 calls, 397,894 tokens in, 28,872 out (71,921 thinking), 22 min",
          "274 answers reused from the same call before",
          "refused: picture unreachable 1",
        ],
      },
    ]);
  });

  /** The manager's ruling on worker two's wiring: the channel reads within the pages read, the trailers' ways within those found. */
  it("says the trailers by their pages read and their ways when the run counts them, and as before when it does not", async () => {
    const trailers = async (extra: Record<string, unknown>) => (await stepsOf({ ...RUN_36, ...extra })).find((s) => s.step === "enrich")!.lines.find((l) => /trailer/.test(l)) ?? null;
    expect(await trailers({ trailerChannelReads: 3, trailersByActSearch: 4, trailersByChannel: 2 })).toBe("41 YouTube pages read for trailers, 3 of them channels; 16 trailers found, 4 by an act's own search, 2 from a channel");
    // One, and none: singular, and a sub-count at 0 not said.
    expect(await trailers({ trailerSearches: 1, trailerChannelReads: 1, trailersFound: 1, trailersByActSearch: 0, trailersByChannel: 1 })).toBe("1 YouTube page read for trailers, 1 of them a channel; 1 trailer found, 1 from a channel");
    expect(await trailers({ trailerChannelReads: 0, trailersByActSearch: 0, trailersByChannel: 0 })).toBe("41 YouTube pages read for trailers; 16 trailers found");
    expect(await trailers({ trailersFound: 0, trailerChannelReads: 2, trailersByActSearch: 0, trailersByChannel: 0 })).toBe("41 YouTube pages read for trailers, 2 of them channels; no trailers found");
    // Any one of the new counts is a run that counts them.
    expect(await trailers({ trailersByChannel: 2 })).toBe("41 YouTube pages read for trailers; 16 trailers found, 2 from a channel");
    // An older run's counts, none of the three: its old line.
    expect(await trailers({})).toBe("trailers: 16 found and 41 searched for");
    expect(await trailers({ trailerChannelReads: "3" })).toBe("trailers: 16 found and 41 searched for");
    // None read and none found: no line.
    expect(await trailers({ trailerSearches: 0, trailersFound: 0, trailerChannelReads: 0 })).toBeNull();
  });

  it("takes every number from the counts: each one said is one of the run's, or its minutes", async () => {
    const numbers = new Set<number>();
    const walk = (value: unknown): void => {
      if (typeof value === "number") numbers.add(value);
      else if (typeof value === "string") for (const m of value.matchAll(/\d+/g)) numbers.add(Number(m[0]));
      else if (value && typeof value === "object") for (const v of Object.values(value)) walk(v);
    };
    walk(RUN_36);
    for (const ms of Object.values(RUN_36["modelUsage"] as Record<string, { latencyMs: number }>)) numbers.add(Math.round(ms.latencyMs / 60_000));
    const said = (await stepsOf(RUN_36)).flatMap((s) => s.lines).join(" ").replace(/(\d),(\d)/g, "$1$2");
    // Model names carry digits of their own ("gpt-6", "gemini-3.1"): the words after the stage are the model's.
    for (const m of said.replace(/· [^:]+:/g, "").matchAll(/\d+/g)) expect(numbers.has(Number(m[0])), m[0]).toBe(true);
  });

  it("leaves out a fact with nothing in it, a step with no fact, and says nothing without counts", async () => {
    expect(await stepsOf({ sources: 2, read: 1, walled: 1, happenings: 0, checkFixes: "", modelUsage: { "ask m x": { calls: 0 } } })).toEqual([{ step: "gather", lines: ["2 sources: 1 read and 1 behind a wall"] }]);
    for (const none of [null, undefined, {}, "counts", []]) expect(await stepsOf(none)).toEqual([]);
  });

  it("folds the shown issue's read-out at the foot of Review, and each draft's under it on Make", async () => {
    const shown = await open({ "GET /api/bmoretgif": () => ({ status: 200, body: STATE({ issueRun: { id: 36, friday: "2026-10-23", counts: RUN_36 } }) }) });
    const made = shown.document.getElementById("made") as HTMLDetailsElement;
    expect(made.hidden).toBe(false);
    expect(made.open).toBe(false);
    expect(made.querySelector("summary")!.textContent).toBe("how this edition was made");
    expect([...made.querySelectorAll(".made-steps > li > h3")].map((h) => h.textContent)).toEqual(["gather", "collate and dedup", "enrich", "pictures", "check", "model usage"]);
    expect(made.querySelector(".made-steps li li")!.textContent).toBe("13 sources: 13 read");
    // Without the run's counts, no section.
    const bare = await open({ "GET /api/bmoretgif": () => ({ status: 200, body: STATE() }) });
    expect(bare.document.getElementById("made")!.hidden).toBe(true);
    // A draft shows its own.
    const drafts = await open(
      {
        "GET /api/bmoretgif": () => ({ status: 200, body: STATE({ operator: true }) }),
        "GET /api/bmoretgif/2026-10-23/drafts": () => ({ status: 200, body: { friday: "2026-10-23", drafts: [{ runId: 37, sources: ["bmoreart"], pictures: "now", madeAt: "2026-10-29T16:03:45.647Z", promotedAt: null, counts: { sources: 1, read: 1, listings: 14, happenings: 13 }, hasIssue: true }] } }),
      },
      "#make",
    );
    const draft = drafts.document.querySelector('#drafts li[data-draft="37"] details.made')!;
    expect(draft.querySelector("summary")!.textContent).toBe("how this draft was made");
    expect([...draft.querySelectorAll(".made-steps li li")].map((li) => li.textContent)).toEqual(["1 source: 1 read", "14 listings for the weekend", "13 happenings in the edition"]);
  });
});

/** Plan 70d0de9, cards 1 and 3: the Make tab's sources in the curator order, dragged; and what each one reads. */
describe("the curator order", () => {
  // As GET /api/bmoretgif lists them (worker one, fc6c544): the curator order, each with its kind and its last read.
  const TODAY = new Date();
  TODAY.setUTCHours(9, 58, 0, 0);
  const SOURCES = [
    { id: "beat", label: "Baltimore Beat", url: "https://baltimorebeat.test/events/", home: "https://baltimorebeat.test/", kind: "page", lastRead: "https://baltimorebeat.test/events/?when=weekend", lastReadHops: ["https://baltimorebeat.test/events/?when=weekend"], lastReadAt: TODAY.toISOString(), lastReadRun: 46 },
    { id: "fishbowl", label: "Baltimore Fishbowl", url: "https://baltimorefishbowl.test/category/weekend/?Sort=new", home: null, kind: "article-list", lastRead: "https://baltimorefishbowl.test/2026/10/29/Things-To-Do-This-Weekend/", lastReadHops: [], lastReadAt: "2026-10-23T21:07:44.000Z", lastReadRun: null },
    { id: "indivisible", label: "Indivisible", url: "https://calendar.google.com/calendar/embed?src=x", home: "https://indivisible.test", kind: "gcal", lastRead: null, lastReadHops: [], lastReadAt: null, lastReadRun: null },
    { id: "brew", label: "Baltimore Brew", url: "javascript:alert(1)", home: null, kind: "rss", lastRead: "javascript:alert(1)", lastReadHops: [], lastReadAt: "2026-10-23T21:07:44.000Z", lastReadRun: 40 },
  ];
  const orders: string[][] = [];
  const saves: { order: string[]; enabled: string[]; starred: string[] }[] = [];
  let refuse = false;
  const daemon = (over: Record<string, unknown> = {}) => ({
    "GET /api/bmoretgif": () => ({ status: 200, body: STATE({ operator: true, sources: SOURCES, ...over }) }),
    "GET /api/bmoretgif/2026-10-23/drafts": () => ({ status: 200, body: { friday: "2026-10-23", drafts: [] } }),
    "PUT /api/bmoretgif/sources/order": (body?: string) => {
      const sent = JSON.parse(body ?? "{}");
      orders.push(sent.order);
      saves.push(sent);
      return refuse ? { status: 400, body: { error: "bad_request" } } : { status: 200, body: sent };
    },
  });
  const ids = (window: JSDOM["window"]) => [...window.document.querySelectorAll("#run-source-list .source")].map((row) => (row as HTMLElement).dataset.id);
  /** jsdom has no layout: each source row 50 px high, top to bottom. */
  const layOut = (window: JSDOM["window"]) => {
    for (const row of window.document.querySelectorAll("#run-source-list .source")) {
      (row as HTMLElement).getBoundingClientRect = () => {
        const at = [...row.parentElement!.children].indexOf(row);
        return { top: at * 50, height: 50, bottom: at * 50 + 50, left: 0, right: 300, width: 300, x: 0, y: at * 50, toJSON() {} } as DOMRect;
      };
    }
  };
  const pointer = (window: JSDOM["window"], target: EventTarget, type: string, clientY: number, pointerType = "mouse") => {
    const event = new window.MouseEvent(type, { bubbles: true, clientY });
    Object.defineProperty(event, "pointerType", { value: pointerType });
    target.dispatchEvent(event);
  };
  const handleOf = (window: JSDOM["window"], id: string) => window.document.querySelector(`#run-source-list .source[data-id="${id}"] .handle`) as HTMLButtonElement;

  it("lists the sources in the curator order, each with a 44 px handle, its kind's word and the page it last read written out", async () => {
    const window = await open(daemon(), "#make");
    const doc = window.document;
    expect(ids(window)).toEqual(["beat", "fishbowl", "indivisible", "brew"]);
    expect(handleOf(window, "beat").getAttribute("aria-label")).toBe("Move Baltimore Beat in the curator order");
    expect(doc.getElementById("run-order-hint")!.hidden).toBe(false);
    const line = (id: string) => doc.querySelector(`#run-source-list .source[data-id="${id}"] .reads`)!;
    const links = (id: string) => [...line(id).querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href"), a.getAttribute("target"), a.getAttribute("rel")]);
    // Read today: the time alone, in UTC, and the run.
    expect(line("beat").textContent).toBe("page · https://baltimorebeat.test/events/?when=weekend · read 09:58Z, run 46");
    expect(links("beat")).toEqual([["https://baltimorebeat.test/events/?when=weekend", "https://baltimorebeat.test/events/?when=weekend", "_blank", "noopener noreferrer"]]);
    // Another day: its date too; no run known, none said; the address unaltered (the case of its path kept).
    expect(line("fishbowl").textContent).toBe("article list · https://baltimorefishbowl.test/2026/10/29/Things-To-Do-This-Weekend/ · read Oct 23 21:07Z");
    // Never read.
    expect(line("indivisible").textContent).toBe("calendar · never read");
    expect(links("indivisible")).toEqual([]);
    // A script's address is never a link nor written out.
    expect(line("brew").textContent).toBe("feed · read Oct 23 21:07Z, run 40");
    expect(doc.body.innerHTML).not.toContain("javascript:");
  });

  /** The owner's ask (30 October): how each source is curated, one sentence under the line of what it read. */
  it("says how each source is curated under what it read, as text, and nothing when the config gives no sentence", async () => {
    const curated = SOURCES.map((s) => (s.id === "beat" ? { ...s, curation: "Fortnightly calendar compiled by a named editor <b>from submissions</b>." } : s));
    const window = await open(daemon({ sources: curated }), "#make");
    const row = window.document.querySelector('#run-source-list .source[data-id="beat"]')!;
    expect([...row.children].map((c) => c.className)).toEqual(["handle", "", "star", "reads quiet", "curation quiet"]);
    expect(row.querySelector(".curation")!.textContent).toBe("Fortnightly calendar compiled by a named editor <b>from submissions</b>.");
    expect(row.querySelector(".curation b")).toBeNull();
    expect(window.document.querySelectorAll("#run-source-list .curation")).toHaveLength(1);
  });

  /** Plan 08259fa (1): where a sponsor asks for a listing, the last line of a source's background, linked. */
  it("ends a source's background with where to ask it for a listing: a form, an address, or none and why", async () => {
    const submits: Record<string, string> = { beat: "mailto:events@baltimorebeat.test", fishbowl: "https://baltimorefishbowl.test/submit?a=1", indivisible: "none (office staff only)", brew: "javascript:alert(1)" };
    const sources = SOURCES.map((s) => (submits[s.id] ? { ...s, submit: submits[s.id], curation: s.id === "beat" ? "Compiled from submissions." : undefined } : s));
    const window = await open(daemon({ sources }), "#make");
    const row = (id: string) => window.document.querySelector(`#run-source-list .source[data-id="${id}"]`)!;
    // Last, after the curation sentence.
    expect([...row("beat").children].map((c) => c.className)).toEqual(["handle", "", "star", "reads quiet", "curation quiet", "submit quiet"]);
    expect(row("beat").querySelector(".submit")!.textContent).toBe("Submit: events@baltimorebeat.test");
    expect([...row("beat").querySelectorAll(".submit a")].map((a) => [a.getAttribute("href"), a.getAttribute("target")])).toEqual([["mailto:events@baltimorebeat.test", null]]);
    expect(row("fishbowl").querySelector(".submit")!.textContent).toBe("Submit: https://baltimorefishbowl.test/submit?a=1");
    expect([...row("fishbowl").querySelectorAll(".submit a")].map((a) => [a.getAttribute("href"), a.getAttribute("target")])).toEqual([["https://baltimorefishbowl.test/submit?a=1", "_blank"]]);
    expect(row("indivisible").querySelector(".submit")!.textContent).toBe("Submit: none (office staff only)");
    expect(row("indivisible").querySelector(".submit a")).toBeNull();
    // A script's address, or none given: no line at all.
    expect(row("brew").querySelector(".submit")).toBeNull();
    expect(window.document.querySelectorAll("#run-source-list .submit")).toHaveLength(3);
    expect(window.document.body.innerHTML).not.toContain("javascript:");
    // Anything else the config could not have said is not shown either.
    for (const submit of ["mailto:", "mailto:a@b", "mailto:a@b.test?subject=x", "none", "None (x)", "ftp://x.test/"]) {
      const odd = await open(daemon({ sources: SOURCES.map((s) => (s.id === "beat" ? { ...s, submit } : s)) }), "#make");
      expect(odd.document.querySelector('#run-source-list .source[data-id="beat"] .submit'), submit).toBeNull();
    }
  });

  it("moves a source by its handle — a mouse at once, arrow keys a place at a time — and saves the order", async () => {
    orders.length = 0;
    refuse = false;
    const window = await open(daemon(), "#make");
    layOut(window);
    pointer(window, handleOf(window, "beat"), "pointerdown", 25);
    pointer(window, window, "pointermove", 140);
    pointer(window, window, "pointerup", 140);
    await settle(window);
    expect(ids(window)).toEqual(["fishbowl", "indivisible", "beat", "brew"]);
    expect(orders.at(-1)).toEqual(["fishbowl", "indivisible", "beat", "brew"]);
    // Saved whole: the order with the ticks and stars as they stand.
    expect(saves.at(-1)).toEqual({ order: ["fishbowl", "indivisible", "beat", "brew"], enabled: ["fishbowl", "indivisible", "beat", "brew"], starred: [] });
    expect(window.document.getElementById("run-sources-status")!.textContent).toBe("Saved: 4 of 4 ticked, none starred.");
    const brew = handleOf(window, "brew");
    brew.focus();
    brew.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    await settle(window);
    expect(ids(window)).toEqual(["fishbowl", "indivisible", "brew", "beat"]);
    expect(orders.at(-1)).toEqual(["fishbowl", "indivisible", "brew", "beat"]);
    expect(window.document.activeElement).toBe(brew);
    // The top one up: nowhere to go, nothing sent.
    const sent = orders.length;
    handleOf(window, "fishbowl").dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    await settle(window);
    expect(orders.length).toBe(sent);
  });

  it("on a phone, drags only after a press and hold; a finger that moves at once is scrolling", async () => {
    orders.length = 0;
    refuse = false;
    const window = await open(daemon(), "#make");
    layOut(window);
    pointer(window, handleOf(window, "beat"), "pointerdown", 25, "touch");
    pointer(window, window, "pointermove", 140, "touch");
    pointer(window, window, "pointerup", 140, "touch");
    expect(ids(window)).toEqual(["beat", "fishbowl", "indivisible", "brew"]);
    expect(orders).toEqual([]);
    pointer(window, handleOf(window, "beat"), "pointerdown", 25, "touch");
    await new Promise((resolve) => window.setTimeout(resolve, 350));
    pointer(window, window, "pointermove", 90, "touch");
    pointer(window, window, "pointerup", 90, "touch");
    await settle(window);
    expect(ids(window)).toEqual(["fishbowl", "beat", "indivisible", "brew"]);
    expect(orders.at(-1)).toEqual(["fishbowl", "beat", "indivisible", "brew"]);
  });

  it("goes back to the order last saved when the daemon refuses the new one, and says so", async () => {
    orders.length = 0;
    refuse = true;
    const window = await open(daemon(), "#make");
    handleOf(window, "beat").dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    await settle(window);
    expect(orders.at(-1)).toEqual(["fishbowl", "beat", "indivisible", "brew"]);
    expect(ids(window)).toEqual(["beat", "fishbowl", "indivisible", "brew"]);
    expect(window.document.getElementById("run-sources-status")!.textContent).toBe("Not saved: the daemon answered 400");
    refuse = false;
  });

  /** The owner's ask (30 October): a tick and a star per source, saved with the order; the ticked set a full make. */
  it("ticks and stars each source as the daemon lists them, and saves each change whole", async () => {
    saves.length = 0;
    refuse = false;
    const listed = SOURCES.map((s) => ({ ...s, enabled: s.id !== "brew", starred: s.id === "beat" }));
    const window = await open(daemon({ sources: listed }), "#make");
    const doc = window.document;
    const box = (id: string) => doc.querySelector(`#run-source-list .source[data-id="${id}"] input[type=checkbox]`) as HTMLInputElement;
    const star = (id: string) => doc.querySelector(`#run-source-list .source[data-id="${id}"] .star`) as HTMLButtonElement;
    expect(SOURCES.map((s) => box(s.id).checked)).toEqual([true, true, true, false]);
    expect(SOURCES.map((s) => star(s.id).getAttribute("aria-pressed"))).toEqual(["true", "false", "false", "false"]);
    expect(star("beat").textContent).toBe("\u2605");
    expect(star("fishbowl").getAttribute("aria-label")).toBe("Star Baltimore Fishbowl");
    expect(doc.getElementById("run-order-hint")!.textContent).toBe("Ticks say what a make reads: the ticked set is a full make; fewer named is a draft. The order says whose words win a conflict. A star means only that source's mention of a weekly or monthly happening puts it in the edition.");
    // A tick saved with the order and the stars.
    box("brew").click();
    await settle(window);
    expect(saves.at(-1)).toEqual({ order: ["beat", "fishbowl", "indivisible", "brew"], enabled: ["beat", "fishbowl", "indivisible", "brew"], starred: ["beat"] });
    expect(doc.getElementById("run-sources-status")!.textContent).toBe("Saved: 4 of 4 ticked, 1 starred.");
    // A star, pressed and unpressed.
    star("fishbowl").click();
    await settle(window);
    expect(saves.at(-1)!.starred).toEqual(["beat", "fishbowl"]);
    expect(star("fishbowl").textContent).toBe("\u2605");
    star("beat").click();
    await settle(window);
    expect(saves.at(-1)!.starred).toEqual(["fishbowl"]);
    // A source unticked and saved: the ticked set is still a full make, no list sent.
    box("indivisible").click();
    await settle(window);
    expect(saves.at(-1)!.enabled).toEqual(["beat", "fishbowl", "brew"]);
    // The last tick taken off: never sent, put back, and said.
    const sent = saves.length;
    box("beat").click();
    await settle(window);
    box("fishbowl").click();
    await settle(window);
    box("brew").click();
    await settle(window);
    expect(saves.length).toBe(sent + 2);
    expect(box("brew").checked).toBe(true);
    expect(doc.getElementById("run-sources-status")!.textContent).toBe("Tick at least one source: a make reads the ticked ones.");
    // Refused: the ticks and stars go back to what was last saved.
    refuse = true;
    star("brew").click();
    await settle(window);
    box("indivisible").click();
    await settle(window);
    expect(star("brew").getAttribute("aria-pressed")).toBe("false");
    expect(box("indivisible").checked).toBe(false);
    refuse = false;
    // Tick all: every one, saved.
    doc.getElementById("run-all")!.click();
    await settle(window);
    expect(saves.at(-1)!.enabled).toEqual(["beat", "fishbowl", "indivisible", "brew"]);
  });

  it("makes the ticked set as saved a full make, and fewer named a draft", async () => {
    saves.length = 0;
    refuse = false;
    const listed = SOURCES.map((s) => ({ ...s, enabled: s.id !== "brew", starred: false }));
    const window = await open({ ...daemon({ sources: listed }), "POST /api/bmoretgif/assemble": () => ({ status: 202, body: { started: true, runId: 47 } }) }, "#make");
    const doc = window.document;
    (doc.getElementById("run-start") as HTMLButtonElement).click();
    await settle(window);
    const posts = asked.filter((a) => a.method === "POST").map((a) => JSON.parse(a.body!));
    expect(posts.at(-1)).not.toHaveProperty("sources");
    // One unticked for this make alone, unsaved: a draft over the rest.
    (doc.querySelector('#run-source-list .source[data-id="fishbowl"] input') as HTMLInputElement).checked = false;
    (doc.getElementById("run-start") as HTMLButtonElement).disabled = false;
    (doc.getElementById("run-start") as HTMLButtonElement).click();
    await settle(window);
    expect(asked.filter((a) => a.method === "POST").map((a) => JSON.parse(a.body!)).at(-1)).toMatchObject({ sources: ["beat", "indivisible"] });
  });
});

describe("the reader's filter (plan ef71ef8)", () => {
  // Fri 23, Sat 24, Sun 25 October; three sources; each card its sources (ids) and its starts this weekend.
  const at = (id: string, section: string, sources: string[], starts: string[], more: Record<string, unknown> = {}) => ({ ...ISSUE.happenings[1]!, id, title: id, section, sources, starts, ...more });
  const FILTERED = {
    ...ISSUE,
    sources: [...ISSUE.sources, { id: "fishbowl", label: "Baltimore Fishbowl", url: "https://fishbowl.test/", state: "ok" }],
    happenings: [
      at("two-sources", "one-weekend", ["bmoreart", "indivisible"], ["2026-10-23T19:00"]),
      at("fri-and-sat", "one-weekend", ["fishbowl"], ["2026-10-23T12:00", "2026-10-24T20:00"]),
      at("sunday", "one-weekend", ["indivisible"], ["2026-10-25T10:00"], { flags: [{ kind: "check-unresolved", reason: "place: it moved", tried: [] }] }),
      at("unread", "multi-weekend", ["fishbowl"], []),
      at("sold-sat", "sold-out", ["indivisible"], ["2026-10-24T21:00"]),
    ],
    standing: [
      { title: "Sat market", venue: null, words: "weekly Sat", links: [], starts: ["2026-10-24"], lastSeen: "2026-10-18", from: "record" },
      { title: "Now and then", venue: null, words: "irregular", links: [], starts: [], lastSeen: "2026-10-18", from: "record" },
      { title: "Sun brunch", venue: null, words: "weekly Sun 11a", links: [], starts: ["2026-10-25T11:00"], lastSeen: "2026-10-18", from: "record" },
    ],
  };
  const page = (address = "#review", before?: (window: JSDOM["window"]) => void, more: Record<string, (body?: string) => { status: number; body: unknown }> = {}) =>
    open({ "GET /api/bmoretgif": () => ({ status: 200, body: STATE({ issue: FILTERED, operator: true }) }), ...more }, address, before);
  const cards = (doc: Document) => [...doc.querySelectorAll("#review article.happening")].map((a) => a.id.replace(/^h-/, ""));
  const standing = (doc: Document) => [...doc.querySelectorAll("#standing-list > li strong")].map((s) => s.textContent);
  const change = (window: JSDOM["window"], input: HTMLInputElement, value: boolean | string) => {
    if (typeof value === "boolean") input.checked = value;
    else input.value = value;
    input.dispatchEvent(new window.Event("change", { bubbles: true }));
  };

  it("shows everything with no filter, one row closed under the shell, on Review and Publish only", async () => {
    const window = await page();
    const doc = window.document;
    const row = doc.getElementById("filter") as HTMLDetailsElement;
    expect(row.hidden).toBe(false);
    expect(row.open).toBe(false);
    expect(doc.querySelector("main")!.firstElementChild).toBe(row);
    expect(doc.getElementById("filter-summary")!.textContent).toBe("Showing 5 of 5 · filter ▾");
    expect(cards(doc)).toEqual(["two-sources", "fri-and-sat", "sunday", "unread", "sold-sat"]);
    expect([...doc.querySelectorAll("#filter-sources label")].map((l) => [l.textContent!.trim(), (l.querySelector("input") as HTMLInputElement).checked])).toEqual([
      ["BmoreArt", true],
      ["Indivisible", true],
      ["Baltimore Fishbowl", true],
    ]);
    for (const view of ["#make", "#settings"]) {
      window.location.hash = view;
      window.dispatchEvent(new window.HashChangeEvent("hashchange"));
      expect(row.hidden).toBe(true);
    }
    await settle(window);
    window.location.hash = "#publish";
    window.dispatchEvent(new window.HashChangeEvent("hashchange"));
    expect(row.hidden).toBe(false);
  });

  it("by source: a two-source card with one source unchecked shows; kept in the address and this browser", async () => {
    const window = await page();
    const doc = window.document;
    const indivisible = doc.querySelector('#filter-sources input[value="indivisible"]') as HTMLInputElement;
    change(window, indivisible, false);
    expect(cards(doc)).toEqual(["two-sources", "fri-and-sat", "unread"]);
    expect(doc.getElementById("filter-summary")!.textContent).toBe("Showing 3 of 5 · filter ▾");
    // A section with none left says so; standing rows name no source, so stay.
    expect(doc.getElementById("sold-out-list")!.textContent).toBe("None with this filter.");
    expect(standing(doc)).toEqual(["Sat market", "Sun brunch", "Now and then"]);
    // "Needs a look" is never filtered.
    expect([...doc.querySelectorAll("#flagged > li")].map((li) => li.getAttribute("data-card"))).toEqual(["sunday"]);
    expect(window.location.search).toBe("?src=bmoreart,fishbowl");
    expect(window.location.hash).toBe("#review");
    expect(JSON.parse(window.localStorage.getItem("bmoretgif.filter")!)).toEqual({ sources: ["bmoreart", "fishbowl"], days: null, from: null, to: null, near: null, miles: null });
    // Fishbowl unchecked too: the multi-weekend section has none left.
    const fishbowl = doc.querySelector('#filter-sources input[value="fishbowl"]') as HTMLInputElement;
    change(window, fishbowl, false);
    expect(cards(doc)).toEqual(["two-sources"]);
    expect(doc.getElementById("runs")!.textContent).toBe("None with this filter.");
    change(window, fishbowl, true);
    // Every one checked again is no filter.
    change(window, indivisible, true);
    expect(cards(doc)).toHaveLength(5);
    expect(window.location.search).toBe("");
  });

  it("by day: a Fri+Sat card with only Sat checked shows; a card whose starts could not be read passes", async () => {
    const window = await page("?days=sat#review");
    const doc = window.document;
    expect(cards(doc)).toEqual(["fri-and-sat", "unread", "sold-sat"]);
    expect(doc.getElementById("happenings")!.querySelectorAll("article")).toHaveLength(1);
    expect([...doc.querySelectorAll("#filter-days input")].map((i) => (i as HTMLInputElement).checked)).toEqual([false, true, false]);
    // Standing rows by their starts' days; an irregular one, with none, stays.
    expect(standing(doc)).toEqual(["Sat market", "Now and then"]);
    // Sun added by its check.
    change(window, doc.querySelector('#filter-days input[value="sun"]') as HTMLInputElement, true);
    expect(cards(doc)).toEqual(["fri-and-sat", "sunday", "unread", "sold-sat"]);
    expect(window.location.search).toBe("?days=sat,sun");
  });

  it("by time: any start on a checked day in the window; a start on an unchecked day does not count", async () => {
    const evening = await page("?days=sat&from=19:00&to=23:00#review");
    expect(cards(evening.document)).toEqual(["fri-and-sat", "unread", "sold-sat"]);
    expect([(evening.document.getElementById("filter-from") as HTMLInputElement).value, (evening.document.getElementById("filter-to") as HTMLInputElement).value]).toEqual(["19:00", "23:00"]);
    // Friday from 7p: fri-and-sat's Friday start is noon, and its 8p is a Saturday's.
    const friday = await page("?days=fri&from=19:00#review");
    expect(cards(friday.document)).toEqual(["two-sources", "unread"]);
    expect(friday.document.getElementById("runs")!.textContent).not.toBe("None with this filter.");
    // No day checked: every day's starts; a window past midnight; the standing rows by day alone.
    const late = await page("?from=20:30&to=02:00#review");
    expect(cards(late.document)).toEqual(["unread", "sold-sat"]);
    expect(standing(late.document)).toEqual(["Sat market", "Sun brunch", "Now and then"]);
    expect(late.document.getElementById("happenings")!.textContent).toBe("None with this filter.");
    // A start outside the weekend is on no day of it; a day alone has no time to judge, so passes the window.
    const odd = await open({ "GET /api/bmoretgif": () => ({ status: 200, body: STATE({ issue: { ...FILTERED, happenings: [at("next-week", "one-weekend", ["fishbowl"], ["2026-10-31T21:00"]), at("all-day", "one-weekend", ["fishbowl"], ["2026-10-24"])] }, operator: true }) }) }, "?from=20:30#review");
    expect(cards(odd.document)).toEqual(["all-day"]);
    // A window set by its inputs, then Clear: everything, and the address bare beside its view.
    const window = await page();
    change(window, window.document.getElementById("filter-from") as HTMLInputElement, "11:00");
    change(window, window.document.getElementById("filter-to") as HTMLInputElement, "13:00");
    expect(cards(window.document)).toEqual(["fri-and-sat", "unread"]);
    expect(window.location.search).toBe("?from=11:00&to=13:00");
    (window.document.getElementById("filter-clear") as HTMLButtonElement).click();
    expect(cards(window.document)).toHaveLength(5);
    expect(window.location.search).toBe("");
    expect(window.location.hash).toBe("#review");
    expect(JSON.parse(window.localStorage.getItem("bmoretgif.filter")!)).toEqual({ sources: null, days: null, from: null, to: null, near: null, miles: null });
  });

  it("takes this browser's filter when the address names none, and the address's when it does", async () => {
    const kept = (window: JSDOM["window"]) => window.localStorage.setItem("bmoretgif.filter", JSON.stringify({ sources: ["fishbowl"], days: null, from: null, to: null }));
    const stored = await page("#review", kept);
    expect(cards(stored.document)).toEqual(["fri-and-sat", "unread"]);
    expect(stored.location.search).toBe("?src=fishbowl");
    const asked = await page("?days=sun#review", kept);
    expect(cards(asked.document)).toEqual(["sunday", "unread"]);
    // What cannot be read is no filter: a broken store, junk in the address; the page's other words kept.
    const broken = await page("#review", (window) => window.localStorage.setItem("bmoretgif.filter", "{"));
    expect(cards(broken.document)).toHaveLength(5);
    const junk = await page("?friday=2026-10-23&days=mon&from=25:00#review");
    expect(cards(junk.document)).toHaveLength(5);
    change(junk, junk.document.querySelector('#filter-days input[value="sun"]') as HTMLInputElement, false);
    expect(junk.location.search).toBe("?friday=2026-10-23&days=fri,sat");
  });

  describe("by distance (plan e057b71)", () => {
    // Points around the Inner Harbor: a card at the harbor, one 3 miles north, one 10 miles out, one with no place.
    const HARBOR = { lat: 39.2858, lng: -76.6131 };
    const placed = {
      ...FILTERED,
      happenings: [
        at("harbor", "one-weekend", ["bmoreart"], ["2026-10-23T19:00"], { coords: HARBOR }),
        at("north", "one-weekend", ["bmoreart"], ["2026-10-24T19:00"], { coords: { lat: 39.329, lng: -76.6131 } }),
        at("far", "multi-weekend", ["bmoreart"], [], { coords: { lat: 39.43, lng: -76.6131 } }),
        at("nowhere", "sold-out", ["bmoreart"], ["2026-10-24T21:00"]),
      ],
      standing: [{ title: "Far market", venue: null, words: "weekly Sat", links: [], starts: ["2026-10-24"], lastSeen: "2026-10-18", from: "record", coords: { lat: 39.43, lng: -76.6131 } }],
    };
    const near = (address = "#review", before?: (window: JSDOM["window"]) => void, more: Record<string, (body?: string) => { status: number; body: unknown }> = {}) =>
      open({ "GET /api/bmoretgif": () => ({ status: 200, body: STATE({ issue: placed, operator: true }) }), ...more }, address, before);
    /** A browser whose geolocation answers this point, and counts its asks. */
    const locating = (point: { latitude: number; longitude: number } | "refused", asks: number[]) => (window: JSDOM["window"]) =>
      Object.defineProperty(window.navigator, "geolocation", {
        configurable: true,
        value: { getCurrentPosition: (ok: (p: unknown) => void, no: (e: unknown) => void) => (asks.push(1), point === "refused" ? no({ code: 1 }) : ok({ coords: point })) },
      });

    it("by miles from a point in the address: within shows, beyond hides, one without a place passes and is counted", async () => {
      const window = await near("?near=39.286,-76.613&miles=4#review");
      const doc = window.document;
      expect(cards(doc)).toEqual(["harbor", "north", "nowhere"]);
      expect(doc.getElementById("filter-summary")!.textContent).toBe("Showing 3 of 4 · 1 with no location · filter ▾");
      expect(doc.getElementById("runs")!.textContent).toBe("None with this filter.");
      expect(standing(doc)).toEqual([]);
      expect((doc.getElementById("filter-miles") as HTMLInputElement).value).toBe("4");
      // Two miles: the north card is 3 miles off.
      change(window, doc.getElementById("filter-miles") as HTMLInputElement, "2");
      expect(cards(doc)).toEqual(["harbor", "nowhere"]);
      expect(window.location.search).toBe("?near=39.286,-76.613&miles=2");
      // A point without miles, or miles without a point, filters nothing and says no count.
      const pointOnly = await near("?near=39.286,-76.613#review");
      expect(cards(pointOnly.document)).toHaveLength(4);
      expect(pointOnly.document.getElementById("filter-summary")!.textContent).toBe("Showing 4 of 4 · filter ▾");
      expect(cards((await near("?miles=2#review")).document)).toHaveLength(4);
      // A point that cannot be one is none; so are miles that cannot be.
      expect(cards((await near("?near=139.2,-76.6&miles=1#review")).document)).toHaveLength(4);
      for (const miles of ["0", "-1", "900", "abc"]) expect(cards((await near(`?near=39.286,-76.613&miles=${miles}#review`)).document)).toHaveLength(4);
      // The miles box emptied, or 0: no distance.
      for (const value of ["", "0"]) {
        change(window, doc.getElementById("filter-miles") as HTMLInputElement, "2");
        change(window, doc.getElementById("filter-miles") as HTMLInputElement, value);
        expect(cards(doc)).toHaveLength(4);
        expect(window.location.search).toBe("?near=39.286,-76.613");
      }
      // A distance kept in this browser alone comes back into the address.
      const kept = await near("#review", (w) => w.localStorage.setItem("bmoretgif.filter", JSON.stringify({ near: { lat: 39.286, lng: -76.613 }, miles: 4 })));
      expect(kept.location.search).toBe("?near=39.286,-76.613&miles=4");
    });

    it("near me: the browser asked on the press only, its point rounded to 3 decimals, 2 miles when none was set", async () => {
      const asks: number[] = [];
      const window = await near("#review", locating({ latitude: 39.2858123, longitude: -76.6131456 }, asks));
      expect(asks).toEqual([]);
      (window.document.getElementById("filter-near-me") as HTMLButtonElement).click();
      expect(asks).toEqual([1]);
      expect(window.location.search).toBe("?near=39.286,-76.613&miles=2");
      expect(cards(window.document)).toEqual(["harbor", "nowhere"]);
      expect(window.document.getElementById("filter-near")!.textContent).toBe("From where you are.");
      expect(JSON.parse(window.localStorage.getItem("bmoretgif.filter")!)).toMatchObject({ near: { lat: 39.286, lng: -76.613 }, miles: 2 });
      // Nothing of it went to the daemon: no request carries the point.
      expect(asked.filter((a) => /39\.28|76\.61/.test(a.path + (a.body ?? "")))).toEqual([]);
      // Refused: said, and no filter.
      const refused = await near("#review", locating("refused", []));
      (refused.document.getElementById("filter-near-me") as HTMLButtonElement).click();
      expect(refused.document.getElementById("filter-near")!.textContent).toBe("Where you are was not given; an address will do.");
      expect(cards(refused.document)).toHaveLength(4);
      // Clear: the distance too.
      (window.document.getElementById("filter-clear") as HTMLButtonElement).click();
      expect(window.location.search).toBe("");
      expect(window.document.getElementById("filter-near")!.textContent).toBe("");
    });

    it("an address: one OpenStreetMap search on submit, its words never in the address bar, its credit shown", async () => {
      const searches: string[] = [];
      const osm = { "GET https://nominatim.openstreetmap.org/search": () => ({ status: 200, body: [{ lat: "39.2858123", lon: "-76.6131456", display_name: "Harborplace, Light Street, Baltimore, Maryland" }] }) };
      const window = await near("#review", undefined, osm);
      const doc = window.document;
      const input = doc.getElementById("filter-address") as HTMLInputElement;
      input.value = "  301 Light St  ";
      input.dispatchEvent(new window.Event("input", { bubbles: true }));
      // Typing asks nothing (no autocomplete).
      expect(asked.filter((a) => a.path.includes("nominatim"))).toEqual([]);
      (doc.getElementById("filter-address-form") as HTMLFormElement).dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
      await settle(window);
      searches.push(...asked.filter((a) => a.path.includes("nominatim")).map((a) => a.path));
      expect(searches).toHaveLength(1);
      const url = new URL(searches[0]!);
      expect([url.origin + url.pathname, url.searchParams.get("q"), url.searchParams.get("format"), url.searchParams.get("limit"), url.searchParams.get("countrycodes"), url.searchParams.get("viewbox")]).toEqual([
        "https://nominatim.openstreetmap.org/search", "301 Light St", "jsonv2", "1", "us", "-76.85,39.45,-76.45,39.15",
      ]);
      expect(window.location.search).toBe("?near=39.286,-76.613&miles=2");
      expect(window.location.href).not.toMatch(/Light/i);
      expect(window.localStorage.getItem("bmoretgif.filter")).not.toMatch(/Light/i);
      expect(doc.getElementById("filter-near")!.textContent).toBe("From Harborplace, Light Street, Baltimore, Maryland. © OpenStreetMap contributors");
      expect(cards(doc)).toEqual(["harbor", "nowhere"]);
      // The address's words and its point went to OpenStreetMap only.
      expect(asked.filter((a) => !a.path.includes("nominatim") && /Light|39\.28/.test(a.path + (a.body ?? "")))).toEqual([]);
      expect(doc.getElementById("filter-distance")!.textContent).toContain("A typed address goes to OpenStreetMap's search to be found");
      // Nothing found, or OpenStreetMap down: said, and no filter.
      for (const [answer, said] of [
        [{ status: 200, body: [] }, "OpenStreetMap found no such place; try it with its street and city."],
        [{ status: 503, body: {} }, "OpenStreetMap could not be asked just now."],
      ] as const) {
        const none = await near("#review", undefined, { "GET https://nominatim.openstreetmap.org/search": () => answer });
        (none.document.getElementById("filter-address") as HTMLInputElement).value = "nowhere at all";
        (none.document.getElementById("filter-address-form") as HTMLFormElement).dispatchEvent(new none.Event("submit", { bubbles: true, cancelable: true }));
        await settle(none);
        expect(none.document.getElementById("filter-near")!.textContent).toBe(said);
        expect(cards(none.document)).toHaveLength(4);
      }
    });

    it("names only its origin as the Referer of the daemon's page, whose address carries the point", () => {
      expect(HTML).toContain('<meta name="referrer" content="strict-origin" />');
    });
  });

  it("on Publish: the four buttons, the pages by the preview's cards, front and section pages always", async () => {
    const preview = (cards: unknown) => ({ "GET /api/bmoretgif/2026-10-23/preview": () => ({ status: 200, body: { friday: "2026-10-23", preview: { n: 4, at: "2026-10-25T17:05:00.000Z", pages: 7, issueHash: "h", published: null, current: true, ...(cards ? { cards } : {}) } } }) });
    const CARDS = [{ page: 3, id: "two-sources" }, { page: 4, id: "fri-and-sat" }, { page: 5, id: "sunday" }, { page: 7, id: "sold-sat" }];
    const pages = (doc: Document) => [...doc.querySelectorAll("#pages img")].map((img) => Number(/pages\/(\d+)\.jpg/.exec(img.getAttribute("src")!)![1]));
    const whole = await page("#publish", undefined, preview(CARDS));
    expect([...whole.document.querySelectorAll("#actions button")].map((b) => [b.id, b.textContent!.replace(/\s+/g, " ").trim(), (b as HTMLButtonElement).disabled])).toEqual([
      ["make-preview", "Preview PDF", false],
      ["publish", "Publish to Drive", false],
      ["publish-web", "Publish to the web after Publish to Drive", true],
      ["send-groups", "Send to Groups after a few weeks of dry runs", true],
    ]);
    expect(pages(whole.document)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(whole.document.getElementById("preview-state")!.textContent).not.toMatch(/filter/);
    const saturday = await page("?days=sat#publish", undefined, preview(CARDS));
    expect(pages(saturday.document)).toEqual([1, 2, 4, 6, 7]);
    expect(saturday.document.getElementById("preview-state")!.textContent).toMatch(/ Showing 5 of its 7 pages with the filter\.$/);
    // A card the issue no longer has is shown; a preview from before `cards` shows every page and says so.
    const gone = await page("?days=sat#publish", undefined, preview([...CARDS.slice(0, 3), { page: 7, id: "no-such-card" }]));
    expect(pages(gone.document)).toEqual([1, 2, 4, 6, 7]);
    // All three days checked is no filter: nothing said of one.
    const every = await page("?days=fri,sat,sun#publish", undefined, preview(null));
    expect(every.document.getElementById("preview-state")!.textContent).not.toMatch(/filter/);
    const older = await page("?days=sat#publish", undefined, preview(null));
    expect(pages(older.document)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(older.document.getElementById("preview-state")!.textContent).toMatch(/ The filter needs a new preview: this one shows every page\.$/);
  });
});
