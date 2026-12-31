/**
 * Plan 5c7455f: a published issue's own page on the public site (hosting/tgif/issue.html), in jsdom against a
 * hand-built issue.json and index.json: its pages one to a screen, the readers' filter over them (the mini's own
 * module), its PDF, the Group's join link, its standing happenings, the issues before and after; nothing unsafe
 * shown or linked, nothing read but its two files.
 */
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it } from "vitest";

const HTML = readFileSync("hosting/tgif/issue.html", "utf8");
const APP = readFileSync("hosting/tgif/issue.js", "utf8");
const FILTER = readFileSync("src/ui/bmoretgif-filter.js", "utf8");
const ORIGIN = "https://bmoretgif.example.test";

/** The public subset of an issue (5c7455f): pages with their cards, the cards' sources, starts and points. */
const ISSUE = () => ({
  friday: "2026-11-06",
  weekend: { fri: "2026-11-06", sat: "2026-11-07", sun: "2026-11-08" },
  pdf: "https://drive.google.com/file/d/n06",
  pages: [
    { n: 1, src: "pages/page-001.jpg", card: null },
    { n: 2, src: "pages/page-002.jpg", card: null },
    { n: 3, src: "pages/page-003.jpg", card: "fri-show" },
    { n: 4, src: "pages/page-004.jpg", card: "sat-show" },
    { n: 5, src: "pages/page-005.jpg", card: null },
    { n: 6, src: "pages/page-006.jpg", card: "far-show" },
    { n: 7, src: "https://elsewhere.test/page.jpg", card: null },
    { n: 8, src: "javascript:alert(1)", card: null },
    { n: 9, src: "../2026-10-30/pages/page-001.jpg", card: null },
  ],
  cards: [
    { id: "fri-show", title: "Nervous Verbs", sources: ["bmoreart"], starts: ["2026-11-06T20:00"], coords: { lat: 39.2858, lng: -76.6131 } },
    { id: "sat-show", title: "Pique Collective", sources: ["baltshowplace"], starts: ["2026-11-07T19:00"], coords: { lat: 39.329, lng: -76.6131 } },
    { id: "far-show", title: "Far away", sources: ["bmoreart"], starts: ["2026-11-07T21:00"] },
  ],
  sources: [
    { id: "bmoreart", label: "BmoreArt", icon: "data:image/png;base64,AAAA" },
    { id: "baltshowplace", label: "Balt Show Place", icon: null },
  ],
  standing: [
    { title: "Sat market", place: "32nd Street", repeat: "weekly Sat", url: "https://market.example.test/", starts: ["2026-11-07"], coords: null },
    { title: "Fri social", place: null, repeat: "weekly Fri 6p", url: "http://social.example.test/", starts: ["2026-11-06T18:00"], coords: null },
  ],
});
const INDEX = () => ({
  join: "https://groups.google.com/g/example-tgif",
  issues: [
    { friday: "2026-11-13", page: "/2026-11-13" },
    { friday: "2026-11-06", page: "/2026-11-06" },
    { friday: "2026-10-30" },
    { friday: "2026-10-23", page: "/2026-10-23/" },
    { friday: "2026-10-16", page: "javascript:alert(1)" },
    { friday: "2026-10-09", page: "/2026-10-09" },
  ],
});

let dom: JSDOM | null = null;
let asked: string[] = [];
afterEach(() => dom?.window.close());

async function open(path: string, answers: Record<string, { status: number; body?: unknown }> = { "/2026-11-06/issue.json": { status: 200, body: ISSUE() }, "/index.json": { status: 200, body: INDEX() } }) {
  asked = [];
  dom = new JSDOM(HTML, { url: `${ORIGIN}${path}`, pretendToBeVisual: true, runScripts: "outside-only" });
  const { window } = dom;
  Object.defineProperty(window, "fetch", {
    configurable: true,
    value: async (url: string) => {
      asked.push(url);
      const answer = answers[url] ?? { status: 404, body: {} };
      return { ok: answer.status < 300, status: answer.status, json: async () => answer.body };
    },
  });
  window.eval(FILTER);
  window.eval(APP);
  for (let i = 0; i < 6; i++) await new Promise((resolve) => window.setTimeout(resolve, 0));
  return window;
}
const pages = (doc: Document) => [...doc.querySelectorAll("#issue-pages img")].map((img) => img.getAttribute("src"));

describe("an issue's own page (plan 5c7455f)", () => {
  it("shows the issue's pages one to a screen, its PDF, the Group, and reads its two files only", async () => {
    const window = await open("/2026-11-06");
    const doc = window.document;
    expect(asked).toEqual(["/2026-11-06/issue.json", "/index.json"]);
    expect(doc.getElementById("issue-date")!.textContent).toBe("Friday, November 6, 2026");
    expect(doc.title).toBe("bmoreTGIF Nov 6, 2026");
    // Its own folder's pictures only: another site's, a script's and another issue's are none.
    expect(pages(doc)).toEqual(["/2026-11-06/pages/page-001.jpg", "/2026-11-06/pages/page-002.jpg", "/2026-11-06/pages/page-003.jpg", "/2026-11-06/pages/page-004.jpg", "/2026-11-06/pages/page-005.jpg", "/2026-11-06/pages/page-006.jpg"]);
    expect(doc.querySelector('#issue-pages [data-card="fri-show"] img')!.getAttribute("alt")).toBe("Nervous Verbs: page 3 of the edition of Friday, November 6, 2026");
    expect(doc.getElementById("issue-pdf")!.getAttribute("href")).toBe("https://drive.google.com/file/d/n06");
    expect(doc.getElementById("issue-pdf")!.hidden).toBe(false);
    expect(doc.getElementById("join")!.getAttribute("href")).toBe("https://groups.google.com/g/example-tgif");
    expect(doc.getElementById("issue-state")!.hidden).toBe(true);
    expect(doc.getElementById("filter")!.hidden).toBe(false);
    expect(doc.getElementById("filter-summary")!.textContent).toBe("Showing 3 of 3 · filter ▾");
    expect([...doc.querySelectorAll("#filter-sources label")].map((l) => l.textContent!.trim())).toEqual(["BmoreArt", "Balt Show Place"]);
    expect(doc.body.innerHTML).not.toContain("javascript:");
    // The address with a slash is the same issue.
    expect(pages((await open("/2026-11-06/")).document)).toHaveLength(6);
  });

  it("filters its card pages as the mini's page does, every page that is no card's always shown", async () => {
    const saturday = await open("/2026-11-06?days=sat");
    expect(pages(saturday.document).map((p) => p!.slice(-7))).toEqual(["001.jpg", "002.jpg", "004.jpg", "005.jpg", "006.jpg"]);
    expect(saturday.document.getElementById("filter-summary")!.textContent).toBe("Showing 2 of 3 · filter ▾");
    // By source, through the row's own check.
    const window = await open("/2026-11-06");
    const box = window.document.querySelector('#filter-sources input[value="bmoreart"]') as HTMLInputElement;
    box.checked = false;
    box.dispatchEvent(new window.Event("change", { bubbles: true }));
    expect(pages(window.document).map((p) => p!.slice(-7))).toEqual(["001.jpg", "002.jpg", "004.jpg", "005.jpg"]);
    expect(window.location.search).toBe("?src=baltshowplace");
    // By distance: the card with no point passes and is counted.
    const near = await open("/2026-11-06?near=39.286,-76.613&miles=2");
    expect(pages(near.document).map((p) => p!.slice(-7))).toEqual(["001.jpg", "002.jpg", "003.jpg", "005.jpg", "006.jpg"]);
    expect(near.document.getElementById("filter-summary")!.textContent).toBe("Showing 2 of 3 · 1 with no location · filter ▾");
  });

  it("lists its standing happenings under the pages, by the filter's days, an https page alone linked", async () => {
    const window = await open("/2026-11-06");
    const rows = [...window.document.querySelectorAll("#standing-list > li")];
    expect(rows.map((li) => li.textContent)).toEqual(["Sat market, 32nd Street — weekly Sat", "Fri social — weekly Fri 6p"]);
    expect([...window.document.querySelectorAll("#standing-list a")].map((a) => a.getAttribute("href"))).toEqual(["https://market.example.test/"]);
    expect(window.document.getElementById("standing")!.hidden).toBe(false);
    const sunday = await open("/2026-11-06?days=sun");
    expect(sunday.document.getElementById("standing-list")!.textContent).toBe("None with this filter.");
    const none = await open("/2026-11-06", { "/2026-11-06/issue.json": { status: 200, body: { ...ISSUE(), standing: [] } }, "/index.json": { status: 200, body: INDEX() } });
    expect(none.document.getElementById("standing")!.hidden).toBe(true);
  });

  it("links the issues before and after that have a page, by the archive's index", async () => {
    const window = await open("/2026-11-06");
    const [previous, next] = [window.document.getElementById("previous")!, window.document.getElementById("next")!];
    expect([previous.hidden, previous.getAttribute("href"), previous.textContent]).toEqual([false, "/2026-10-23", "← the edition of Oct 23"]);
    expect([next.hidden, next.getAttribute("href"), next.textContent]).toEqual([false, "/2026-11-13", "the edition of Nov 13 →"]);
    const first = await open("/2026-10-09", { "/2026-10-09/issue.json": { status: 200, body: { ...ISSUE(), friday: "2026-10-09", weekend: { fri: "2026-10-09", sat: "2026-10-10", sun: "2026-10-11" } } }, "/index.json": { status: 200, body: INDEX() } });
    expect(first.document.getElementById("previous")!.hidden).toBe(true);
    expect(first.document.getElementById("next")!.getAttribute("href")).toBe("/2026-10-23");
  });

  it("says so when the address names no issue, or the issue cannot be read, and leaves the rest hidden", async () => {
    const nowhere = await open("/about");
    expect(nowhere.document.getElementById("issue-state")!.textContent).toBe("This address names no edition; every edition is on the home page.");
    expect(asked).toEqual([]);
    const unread = await open("/2026-11-20", { "/index.json": { status: 200, body: INDEX() } });
    expect(unread.document.getElementById("issue-state")!.textContent).toBe("This edition could not be read just now, or it is not on the web; the home page has every edition.");
    expect(unread.document.getElementById("filter")!.hidden).toBe(true);
    expect(unread.document.getElementById("issue-pdf")!.hidden).toBe(true);
    expect(pages(unread.document)).toEqual([]);
    // No cards (an issue from before them): every page, no filter row.
    const plain = await open("/2026-11-06", { "/2026-11-06/issue.json": { status: 200, body: { ...ISSUE(), cards: [], pdf: "javascript:alert(1)" } }, "/index.json": { status: 404 } });
    expect(pages(plain.document)).toHaveLength(6);
    expect(plain.document.getElementById("filter")!.hidden).toBe(true);
    expect(plain.document.getElementById("issue-pdf")!.hidden).toBe(true);
  });
});
