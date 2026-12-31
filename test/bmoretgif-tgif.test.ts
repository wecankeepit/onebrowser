/**
 * Plan 359c0b6: bmoreTGIF's public page (hosting/tgif), in jsdom against a hand-built archive index: the latest
 * issue, how to get it Fridays, every issue newest first; nothing it does not have shown, nothing unsafe linked,
 * nothing read but the index.
 */
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it } from "vitest";

const HTML = readFileSync("hosting/tgif/index.html", "utf8");
const APP = readFileSync("hosting/tgif/tgif.js", "utf8");
const ORIGIN = "https://bmoretgif.example.test";

/** Worker one's index (docs/api.md): three issues, one out of order; and two it must pass over. The Group's link as it may come. */
const thumb = (day: string) => ({ src: `thumbs/${day}.jpg`, width: 400, height: 518 });
/** Worker one's standing rows (plan d0d3afa), as the record keeps them: a full https page, http, a script's, a bare host, rows short of a field; junk among them. */
const STANDING = () => [
  { title: "Charm City Night Market Open Mic", place: "Motor House", repeat: "every Friday, 8 pm", url: "https://motorhouse.example.test/open-mic" },
  { title: "Saturday Morning Clay", place: "Baltimore Clayworks", repeat: "Saturdays, 10 am", url: "http://clayworks.example.test/" },
  { title: "  Waverly Farmers Market  ", place: "32nd Street", repeat: null, url: "javascript:alert(1)" },
  { title: "Drink and Draw", place: "  ", repeat: "first Thursday of the month", url: "instagram" },
  { title: "Book Swap", repeat: 7, url: "pages/book-swap.html" },
  { title: "   ", place: "nowhere", repeat: "never", url: "https://untitled.example.test/" },
  { place: "no title at all" },
  "a row as a string",
  null,
];
const INDEX = () => ({
  version: 1,
  updated: "2026-03-27T16:02:11.000Z",
  latest: "2026-03-27",
  join: "https://groups.google.com/g/example-tgif",
  issues: [
    { friday: "2026-03-13", name: "bmoreTGIF.example.org 20260313", from: "archive", pdf: "https://drive.google.com/file/d/m13", thumb: thumb("20260313"), pages: null, counts: { oneWeekend: 38, multiWeekend: 7, soldOut: 0, standing: 12, upcoming: null }, quote: "“The city is a garden.”", sources: ["BmoreArt", "Baltimore Fishbowl"], standing: STANDING() },
    {
      friday: "2026-03-27",
      name: "bmoreTGIF.example.org 20260327",
      from: "published",
      pdf: "https://drive.google.com/file/d/m27",
      thumb: thumb("20260327"),
      pages: ["pages/20260327/page-001.jpg", "pages/20260327/page-002.jpg"],
      counts: { oneWeekend: 41, multiWeekend: 9, soldOut: 2, standing: 14, upcoming: 3 },
      quote: "Happiness rhymes with happening.",
      sources: ["bmoreart", "the baltimore banner", "balt show place"],
      standing: STANDING(),
    },
    { friday: "2026-03-20", name: "bmoreTGIF.example.org 20260320", from: "archive", pdf: "javascript:alert(1)", thumb: { src: "data:image/png;base64,AAAA", width: 1, height: 1 }, pages: null, counts: { oneWeekend: null, multiWeekend: null, soldOut: null, standing: null, upcoming: null }, quote: null, sources: [] },
    { friday: "not a date", pdf: "https://drive.google.com/file/d/x" },
    null,
  ],
});

let dom: JSDOM | null = null;
let asked: string[] = [];
afterEach(() => dom?.window.close());

async function open(answer: { status: number; body?: unknown } | "throws") {
  asked = [];
  dom = new JSDOM(HTML, { url: `${ORIGIN}/`, pretendToBeVisual: true, runScripts: "outside-only" });
  const { window } = dom;
  Object.defineProperty(window, "fetch", {
    configurable: true,
    value: async (path: string) => {
      asked.push(path);
      if (answer === "throws") throw new TypeError("offline");
      return { ok: answer.status < 300, status: answer.status, json: async () => answer.body };
    },
  });
  window.eval(APP);
  for (let i = 0; i < 4; i++) await new Promise((resolve) => window.setTimeout(resolve, 0));
  return window.document;
}
const text = (doc: Document, id: string) => doc.getElementById(id)!.textContent;

describe("bmoreTGIF's public page (plan 359c0b6)", () => {
  it("opens with the masthead, then the latest issue: its date, its PDF, what it carried, its pages as they print", async () => {
    const doc = await open({ status: 200, body: INDEX() });
    expect(doc.querySelector("h1")!.textContent).toBe("bmoreTGIF");
    expect(doc.querySelector(".tagline")!.textContent).toBe("happiness rhymes with happening");
    expect(doc.getElementById("latest")!.hidden).toBe(false);
    expect(text(doc, "latest-date")).toBe("Friday, March 27, 2026");
    expect(doc.getElementById("latest-pdf")!.getAttribute("href")).toBe("https://drive.google.com/file/d/m27");
    const said = doc.getElementById("latest-overview")!;
    expect(said.querySelector(".counts")!.textContent).toBe("41 this weekend, 9 multi-weekend, 2 sold out, 14 standing, 3 upcoming");
    // The quote as written, no marks added.
    expect(said.querySelector(".quote")!.textContent).toBe("Happiness rhymes with happening.");
    expect(said.querySelector(".sources")!.textContent).toBe("from bmoreart, the baltimore banner, balt show place");
    expect([...doc.querySelectorAll("#latest-pages img")].map((img) => [(img as HTMLImageElement).src, img.getAttribute("alt")])).toEqual([
      [`${ORIGIN}/pages/20260327/page-001.jpg`, "Page 1 of the edition of Friday, March 27, 2026"],
      [`${ORIGIN}/pages/20260327/page-002.jpg`, "Page 2 of the edition of Friday, March 27, 2026"],
    ]);
    // One read, the index beside it: nothing sent anywhere.
    expect(asked).toEqual(["index.json"]);
  });

  it("says how to get it Fridays: the Group with the one line it needs, else the PDF and the feed", async () => {
    const doc = await open({ status: 200, body: INDEX() });
    expect(doc.getElementById("join-line")!.hidden).toBe(false);
    expect(doc.getElementById("join")!.getAttribute("href")).toBe("https://groups.google.com/g/example-tgif");
    expect(text(doc, "join-line")).toBe("get it Fridays by e-mail — joining needs a Google account");
    expect(doc.getElementById("no-account-pdf")!.hidden).toBe(false);
    expect(doc.getElementById("no-account-pdf")!.getAttribute("href")).toBe("https://drive.google.com/file/d/m27");
    expect(doc.getElementById("feed")!.getAttribute("href")).toBe("feed.xml");
    expect(doc.querySelector('link[rel="alternate"]')!.getAttribute("href")).toBe("feed.xml");
    // The index's `join` alone: without one, or with one that is not https, or with no index, there is no button.
    const bare = await open({ status: 200, body: { ...INDEX(), join: undefined, group: "https://groups.google.com/g/another" } });
    expect(bare.getElementById("join-line")!.hidden).toBe(true);
    const unsafe = await open({ status: 200, body: { ...INDEX(), join: "javascript:alert(1)" } });
    expect(unsafe.getElementById("join-line")!.hidden).toBe(true);
    expect(unsafe.getElementById("join")!.hasAttribute("href")).toBe(false);
    const unread = await open({ status: 404, body: {} });
    expect(unread.getElementById("join-line")!.hidden).toBe(true);
    expect(unread.getElementById("feed")!.hidden).toBe(false);
  });

  it("lists every issue before the latest, newest first, each its first page, its date and what it carried, linked to its PDF", async () => {
    const doc = await open({ status: 200, body: INDEX() });
    // The latest is the hero above: the grid starts at the second.
    expect(text(doc, "archive-state")).toBe("2 editions before it, newest first.");
    const items = [...doc.querySelectorAll("#issues > li")];
    expect(items.map((li) => li.getAttribute("data-friday"))).toEqual(["2026-03-20", "2026-03-13"]);
    const [unsafe, older] = items as [Element, Element];
    expect(older.querySelector("a")!.getAttribute("href")).toBe("https://drive.google.com/file/d/m13");
    expect(older.querySelector("a")!.getAttribute("aria-label")).toBe("The edition of Friday, March 13, 2026, its PDF");
    const img = older.querySelector("img.thumb") as HTMLImageElement;
    expect([img.src, img.getAttribute("width"), img.getAttribute("height")]).toEqual([`${ORIGIN}/thumbs/20260313.jpg`, "400", "518"]);
    expect(older.querySelector(".when")!.textContent).toBe("Mar 13, 2026");
    // A section with nothing in it (0) or none at all (null) not said; the quote with its own marks; the sources' labels as one line.
    expect(older.querySelector(".counts")!.textContent).toBe("38 this weekend, 7 multi-weekend, 12 standing");
    expect(older.querySelector(".quote")!.textContent).toBe("“The city is a garden.”");
    expect(older.querySelector(".sources")!.textContent).toBe("from BmoreArt, Baltimore Fishbowl");
    // A script's address is never linked, nor a data: picture loaded; with nothing to say, no overview.
    expect(unsafe.querySelector("a")).toBeNull();
    expect(unsafe.querySelector("img")).toBeNull();
    expect(unsafe.querySelector(".thumb.none")).not.toBeNull();
    expect(unsafe.querySelector(".overview")).toBeNull();
    expect(doc.body.innerHTML).not.toContain("javascript:");
  });

  it("shows the latest's first page linked to its PDF when it has no pages, and leaves out what it lacks", async () => {
    const doc = await open({ status: 200, body: { issues: [{ friday: "2026-03-27", pdf: "https://drive.google.com/file/d/m27", thumb: thumb("20260327"), pages: null, counts: null, quote: null, sources: null }] } });
    const cover = doc.querySelector("#latest-pages a")!;
    expect(cover.getAttribute("href")).toBe("https://drive.google.com/file/d/m27");
    expect(cover.querySelector("img")!.getAttribute("alt")).toBe("The first page of the edition of Friday, March 27, 2026");
    expect(doc.getElementById("latest-overview")!.hidden).toBe(true);
    // No PDF: no PDF link anywhere.
    const bare = await open({ status: 200, body: { issues: [{ friday: "2026-03-27" }] } });
    expect(bare.getElementById("latest-pdf")!.closest("p")!.hidden).toBe(true);
    expect(bare.getElementById("no-account-pdf")!.hidden).toBe(true);
    expect(bare.querySelector("#issues a")).toBeNull();
    // Its only issue the latest: none before it.
    expect(text(bare, "archive-state")).toBe("No edition before it yet.");
    expect(bare.querySelectorAll("#issues > li")).toHaveLength(0);
  });

  it("lists the latest issue's standing happenings under its pages, a title linked only to an https page; an issue without them unchanged (plan d0d3afa)", async () => {
    const doc = await open({ status: 200, body: INDEX() });
    const block = doc.getElementById("latest-standing")!;
    // Under the latest's pages, inside its section.
    expect(block.parentElement!.id).toBe("latest");
    expect(block.previousElementSibling!.id).toBe("latest-pages");
    expect(block.querySelector("h3")!.textContent).toBe("standing happenings");
    const rows = [...block.querySelectorAll("li")];
    expect(rows.map((li) => li.textContent)).toEqual([
      "Charm City Night Market Open Mic, Motor House — every Friday, 8 pm",
      "Saturday Morning Clay, Baltimore Clayworks — Saturdays, 10 am",
      "Waverly Farmers Market, 32nd Street",
      "Drink and Draw — first Thursday of the month",
      "Book Swap",
    ]);
    // Only the https page is a link, in a new tab; http, a script's, a bare word and a relative address are the title as text.
    expect([...block.querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href"), a.getAttribute("target"), a.getAttribute("rel")])).toEqual([
      ["Charm City Night Market Open Mic", "https://motorhouse.example.test/open-mic", "_blank", "noopener"],
    ]);
    expect(rows.map((li) => li.querySelector("strong")!.textContent)).toEqual(["Charm City Night Market Open Mic", "Saturday Morning Clay", "Waverly Farmers Market", "Drink and Draw", "Book Swap"]);
    expect(doc.body.innerHTML).not.toContain("javascript:");
    // The archive's tiles keep their count and no list.
    expect(doc.querySelectorAll(".standing-list")).toHaveLength(1);
    expect(doc.querySelector('#issues > li[data-friday="2026-03-13"] .standing-list')).toBeNull();
    // No field, an empty one, one not a list, or rows with no title: nothing, the pages last in the section as before.
    for (const standing of [undefined, [], "standing", [{ place: "x" }, null]]) {
      const index = INDEX();
      (index.issues[1] as Record<string, unknown>).standing = standing;
      const without = await open({ status: 200, body: index });
      expect(without.getElementById("latest-standing")).toBeNull();
      expect(without.getElementById("latest")!.lastElementChild!.id).toBe("latest-pages");
    }
    // A latest issue with no pages: the list under its first page.
    const cover = await open({ status: 200, body: { issues: [{ friday: "2026-03-27", pdf: "https://drive.google.com/file/d/m27", thumb: thumb("20260327"), pages: null, standing: [{ title: "Open Mic", url: "https://example.test/mic" }] }] } });
    expect(cover.getElementById("latest-standing")!.previousElementSibling!.id).toBe("latest-pages");
    expect(cover.querySelector("#latest-standing li")!.textContent).toBe("Open Mic");
  });

  it("links the latest issue and each archive tile to its own page once it is on the web, else to its PDF (plan 5c7455f)", async () => {
    const index = INDEX();
    (index.issues[1] as Record<string, unknown>).page = "/2026-03-27";
    (index.issues[0] as Record<string, unknown>).page = "/2026-03-13/";
    (index.issues[2] as Record<string, unknown>).page = "javascript:alert(1)";
    const doc = await open({ status: 200, body: index });
    const page = doc.getElementById("latest-page")!;
    expect([page.hidden, page.getAttribute("href"), page.textContent]).toEqual([false, "/2026-03-27", "this edition's page"]);
    expect(doc.getElementById("latest-pdf")!.getAttribute("href")).toBe("https://drive.google.com/file/d/m27");
    const older = doc.querySelector('#issues > li[data-friday="2026-03-13"] a')!;
    expect([older.getAttribute("href"), older.getAttribute("aria-label")]).toEqual(["/2026-03-13", "The edition of Friday, March 13, 2026, its page"]);
    // An address that is no issue's page is none.
    expect(doc.querySelector('#issues > li[data-friday="2026-03-20"] a')).toBeNull();
    // Without one, as before: the PDF, and the page's link hidden.
    const before = await open({ status: 200, body: INDEX() });
    expect(before.getElementById("latest-page")!.hidden).toBe(true);
    expect(before.querySelector('#issues > li[data-friday="2026-03-13"] a')!.getAttribute("href")).toBe("https://drive.google.com/file/d/m13");
    // A page and no PDF: the actions row stays, the PDF's link hidden.
    const pageOnly = await open({ status: 200, body: { issues: [{ friday: "2026-03-27", page: "/2026-03-27" }] } });
    expect(pageOnly.getElementById("latest-pdf")!.hidden).toBe(true);
    expect(pageOnly.getElementById("latest-page")!.closest("p")!.hidden).toBe(false);
  });

  it("says so when the archive cannot be read, the latest left hidden and the feed offered", async () => {
    for (const answer of [{ status: 404, body: {} }, "throws" as const]) {
      const doc = await open(answer);
      expect(doc.getElementById("latest")!.hidden).toBe(true);
      expect(text(doc, "archive-state")).toBe("The archive could not be read just now; the feed has every edition.");
      expect(doc.getElementById("feed")!.getAttribute("href")).toBe("feed.xml");
    }
    const empty = await open({ status: 200, body: { issues: [] } });
    expect(text(empty, "archive-state")).toBe("No edition before it yet.");
    expect(empty.getElementById("latest")!.hidden).toBe(true);
  });
});
