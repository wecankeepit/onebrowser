/**
 * M40 piece 2: a capture's listings. The model's answer is a fixture; what is
 * pinned is what the code does with it — numbers held to the capture, the
 * window held to the weekend, the words held to the page — and that a
 * calendar needs no model.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { drawnFromPage, extractListings, listingsPrompt, LISTINGS_SCHEMA, samePageAs, textAround, titledLink, validateListings, calendarListings, calendarText, eventUrl, withoutStop, judgedAgain } from "../src/bmoretgif/listings.ts";
import { BmoretgifFiles, type CalendarCapture, type PageCapture } from "../src/bmoretgif/files.ts";
import { absent, held } from "./docs-here.ts";

const WEEKEND = { fri: "2026-10-23", sat: "2026-10-24", sun: "2026-10-25" };

const TEXT = [
  "This weekend in Baltimore",
  "⟦img 1⟧ ⟦1⟧ Opening night at the Gallery Friday October 23 at 7 pm: a new show of prints by local artists, with music.",
  "⟦2⟧ Tickets",
  "⟦img 2⟧ ⟦3⟧ Harbor history walk Saturday at 10 am, meet at the pier.",
  "⟦4⟧ All-month exhibition, through November 30.",
  "⟦5⟧ Last week's market",
].join("\n");

const capture: PageCapture = {
  source: "bmoreart",
  kind: "page",
  url: "https://bmoreart.test/events",
  hops: ["https://bmoreart.test/events"],
  finalUrl: "https://bmoreart.test/events",
  title: "Events — BmoreArt",
  capturedAt: "2026-10-23T08:00:00.000Z",
  text: TEXT,
  links: [1, 2, 3, 4, 5].map((n) => ({ n, url: `https://bmoreart.test/e/${n}`, text: `link ${n}` })),
  images: [
    { n: 1, src: "https://bmoreart.test/a.jpg", alt: "prints", width: 600, height: 400 },
    { n: 2, src: "https://bmoreart.test/b.jpg", alt: "", width: 400, height: 400 },
  ],
  bytes: TEXT.length,
  truncated: false,
  signature: { links: 5, images: 2, dated: 6 },
  dated: true,
};

describe("the prompt", () => {
  it("names the weekend, the marker rule and the page, and asks for numbers, never addresses", () => {
    const prompt = listingsPrompt(capture, WEEKEND);
    expect(prompt.system).toContain("Friday, October 23, 2026 to Sunday, October 25, 2026");
    expect(prompt.system).toMatch(/Use only numbers the page shows; never write an address/);
    expect(prompt.system).toMatch(/copied in the page's own words/);
    expect(prompt.user).toContain(TEXT);
    expect(prompt.user).toContain("Read: 2026-10-23T08:00:00.000Z");
    expect(LISTINGS_SCHEMA.properties.listings.items.required).toEqual(["title", "startDate", "links", "images", "sourceText"]);
  });
});

describe("the model's answer, held to the capture and the weekend", () => {
  const answer = {
    listings: [
      {
        title: "Opening night",
        startDate: "2026-10-23",
        startTime: "19:00",
        venue: "The Gallery",
        address: "123 Main St",
        links: [1, 2, 99],
        images: [1, 7],
        sourceText: "Opening night at the Gallery Friday October 23 at 7 pm: a new show of prints by local artists, with music.",
      },
      { title: "Harbor history walk", startDate: "2026-10-24", startTime: "10:00", links: [3], images: [2], sourceText: "A delightful guided stroll revealing hidden maritime secrets" },
      { title: "All-month exhibition", startDate: "2026-10-01", endDate: "2026-11-30", links: [4], images: [], sourceText: "All-month exhibition, through November 30." },
      { title: "Last week's market", startDate: "2026-10-17", startTime: "09:00", links: [5], images: [], sourceText: "Last week's market" },
      { title: "Impossible", startDate: "2026-02-30", links: [], images: [], sourceText: "x" },
      { title: "Backwards", startDate: "2026-10-24", startTime: "20:00", endDate: "2026-10-24", endTime: "18:00", links: [], images: [], sourceText: "x" },
      { title: "Odd clock", startDate: "2026-10-25", startTime: "7pm", links: [], images: [], sourceText: "Harbor history walk" },
      // A play's run: its weekend's performances, held to real days of this weekend and real clocks.
      {
        title: "A long run",
        startDate: "2026-10-09",
        startTime: "20:00",
        endDate: "2026-11-08",
        links: [],
        images: [],
        sourceText: "Harbor history walk",
        weekendTimes: [
          { date: "2026-10-24", time: "20:00" },
          { date: "2026-10-23", time: "20:00" },
          { date: "2026-10-25", time: "14:00" },
          { date: "2026-10-25", time: "14:00" },
          { date: "2026-10-30", time: "20:00" },
          { date: "2026-10-24", time: "8pm" },
          { date: "2026-02-30", time: "20:00" },
        ],
      },
    ],
  };

  it("keeps a run's starts on this weekend's days, and its own start when that is one", () => {
    const { listings } = validateListings(answer, capture, WEEKEND);
    const starts = Object.fromEntries(listings.map((l) => [l.title, l.weekendStarts]));
    expect(starts["A long run"]).toEqual(["2026-10-23T20:00", "2026-10-24T20:00", "2026-10-25T14:00"]);
    expect(starts["All-month exhibition"]).toEqual([]);
    expect(starts["Opening night"]).toEqual(["2026-10-23T19:00"]);
    expect(starts["Odd clock"]).toEqual([]);
  });

  it("keeps how each occurs only when it is one of the three", () => {
    const occurs = validateListings(
      {
        listings: [
          { title: "Opening night", startDate: "2026-10-23", links: [], images: [], sourceText: "Opening night", occurs: "once" },
          { title: "A long run", startDate: "2026-10-09", endDate: "2026-11-08", links: [], images: [], sourceText: "Harbor history walk", occurs: "performances" },
          { title: "All-month exhibition", startDate: "2026-10-01", endDate: "2026-11-30", links: [], images: [], sourceText: "All-month exhibition", occurs: "hours" },
          { title: "Odd clock", startDate: "2026-10-25", links: [], images: [], sourceText: "Harbor history walk", occurs: "sometimes" },
        ],
      },
      capture,
      WEEKEND,
    ).listings.map((l) => [l.title, l.occurs ?? null]);
    expect(occurs).toEqual([
      ["All-month exhibition", "hours"],
      ["A long run", "performances"],
      ["Opening night", "once"],
      ["Odd clock", null],
    ]);
  });

  it("keeps the weekend's happenings with their links and pictures by number, and counts what it drops", () => {
    const { listings, dropped } = validateListings(answer, capture, WEEKEND);
    expect(listings.map((l) => [l.title, l.start, l.end, l.oneWeekend])).toEqual([
      ["All-month exhibition", "2026-10-01", "2026-11-30", false],
      ["A long run", "2026-10-09T20:00", "2026-11-08", false],
      ["Opening night", "2026-10-23T19:00", null, true],
      ["Harbor history walk", "2026-10-24T10:00", null, true],
      // A clock time the code cannot read leaves the day alone.
      ["Odd clock", "2026-10-25", null, true],
    ]);
    const opening = listings.find((l) => l.title === "Opening night")!;
    expect(opening.primaryUrls).toEqual([
      { n: 1, url: "https://bmoreart.test/e/1" },
      { n: 2, url: "https://bmoreart.test/e/2" },
    ]);
    expect(opening.images.map((i) => i.src)).toEqual(["https://bmoreart.test/a.jpg"]);
    expect(opening).toMatchObject({ venue: "The Gallery", address: "123 Main St" });
    // Last week's market is outside; the impossible date and the backwards one are bad; 99 and img 7 are unknown.
    expect(dropped).toMatchObject({ outsideWeekend: 1, badDate: 2, unknownNumbers: 2, sourceTextReplaced: 1 });
  });

  it("keeps the page's own words, and replaces words the page never said with its text around the first link", () => {
    const walk = validateListings(answer, capture, WEEKEND).listings.find((l) => l.title === "Harbor history walk")!;
    expect(walk.sourceText).toBe("Harbor history walk Saturday at 10 am, meet at the pier.");
    expect(drawnFromPage("Opening night at the Gallery Friday", TEXT)).toBe(true);
    expect(drawnFromPage("A delightful guided stroll revealing hidden maritime secrets", TEXT)).toBe(false);
    expect(drawnFromPage("", TEXT)).toBe(false);
    // Its own block, nothing before it.
    expect(textAround(TEXT, 3)).toBe("Harbor history walk Saturday at 10 am, meet at the pier.");
    // Too short to say anything ("Tickets"): the next block joins it, up to two.
    expect(textAround(TEXT, 2)).toBe("Tickets Harbor history walk Saturday at 10 am, meet at the pier.");
    expect(textAround(TEXT, 42)).toBe("");
  });

  it("is empty for an answer that is not one", () => {
    expect(validateListings(null, capture, WEEKEND).listings).toEqual([]);
    expect(validateListings({ listings: "no" }, capture, WEEKEND).listings).toEqual([]);
  });
});

/** Run 38's Beat (the manager's card from the owner's read of the 30 October issue): a title linked to its own page. */
describe.skipIf(absent("test/fixtures/bmoretgif/beat-title-links-run-38.json"))("a link that is the listing's title", () => {
  const WEEKEND_38 = { fri: "2026-10-30", sat: "2026-10-31", sun: "2026-11-01" };
  const BEAT = JSON.parse(held("test/fixtures/bmoretgif/beat-title-links-run-38.json", '{"links":[]}')) as PageCapture;
  const PLAZA = "https://baltimoremarkets.org/event/party-on-the-plaza-lexington-market-2/";
  const OTTOBAR = "https://theottobar.com/event/if-you-like-me-youre-going-to-love-my-friends/upstairs-ottobar/baltimore-maryland/";
  // The model's links as run 38 kept them: each block's "for more information" link alone.
  const answer = {
    listings: [
      { title: "Party on the Plaza — Lexington Market", startDate: "2026-10-30", startTime: "15:00", endTime: "18:00", links: [25], images: [], sourceText: "A family-friendly gathering with music, entertainment, great food, and community fun." },
      { title: "“If You Like Me… You’re Going To Love My Friends”", startDate: "2026-10-30", startTime: "18:00", links: [43], images: [], sourceText: "A horror film screening and Q&A from Backpad Productions." },
    ],
  };

  it("leads its links with its own page, ahead of the block's link to a site's list, and counts it", () => {
    const { listings, found } = validateListings(answer, BEAT, WEEKEND_38);
    expect(listings.map((l) => [l.title, l.primaryUrls.map((p) => p.n)])).toEqual([
      ["Party on the Plaza — Lexington Market", [205, 25]],
      ["“If You Like Me… You’re Going To Love My Friends”", [206, 43]],
    ]);
    expect(listings[0]!.primaryUrls[0]!.url).toBe(PLAZA);
    expect(listings[1]!.primaryUrls[0]!.url).toBe(OTTOBAR);
    expect(found).toEqual({ titleLinks: 2, picturesUnder: 0, picturesReassigned: 0, readDayRuns: 0, titleStops: 0 });
  });

  it("takes it by its words alone, quotes, dashes and case aside; never the curator's own page, nor a call to act", () => {
    expect(titledLink("PARTY ON THE PLAZA - Lexington Market", BEAT)).toEqual({ n: 205, url: PLAZA });
    expect(titledLink("If You Like Me... You're Going to Love My Friends", BEAT)).toEqual({ n: 206, url: OTTOBAR });
    // A page's entity and an accent are its letters: the market's own JSON-LD writes "&#038;".
    const written = { ...BEAT, links: [{ n: 7, url: "https://market.example.test/event/trunk/", text: "Party on the Plaza & Trunk or Treat- Lexington Market" }, { n: 8, url: "https://cafe.example.test/night/", text: "Café Night" }] };
    expect(titledLink("Party on the Plaza &#038; Trunk or Treat- Lexington Market", written)).toEqual({ n: 7, url: "https://market.example.test/event/trunk/" });
    expect(titledLink("Cafe Night", written)).toEqual({ n: 8, url: "https://cafe.example.test/night/" });
    // Not a near title: the market's other party that afternoon is another event.
    expect(titledLink("Party on the Plaza & Trunk or Treat — Lexington Market", BEAT)).toBeNull();
    // The curator's own page for it (link 300, added by hand) is never its own page.
    expect(titledLink("Party on the Plaza — Lexington Market", { ...BEAT, links: BEAT.links.filter((l) => l.n === 300) })).toBeNull();
    // A call to act is no title, whatever its length; nor a word or two.
    const calls = { ...BEAT, links: [{ n: 1, url: "https://tickets.example.test/", text: "Buy Tickets" }, { n: 2, url: "https://example.test/more", text: "More Info" }, { n: 3, url: "https://example.test/q", text: "Q&A" }] };
    for (const title of ["Tickets", "Buy Tickets", "More Info", "Q&A"]) expect(titledLink(title, calls)).toBeNull();
  });

  it("is put first once: not again when it leads by another scheme, and moved ahead when given second", () => {
    const http = { ...BEAT, links: [...BEAT.links, { n: 301, url: PLAZA.replace("https://", "http://www."), text: "its page" }] };
    const kept = validateListings({ listings: [{ ...answer.listings[0]!, links: [301, 25] }] }, http, WEEKEND_38);
    expect(kept.listings[0]!.primaryUrls.map((p) => p.n)).toEqual([301, 25]);
    expect(kept.found).toEqual({ titleLinks: 0, picturesUnder: 0, picturesReassigned: 0, readDayRuns: 0, titleStops: 0 });
    const second = validateListings({ listings: [{ ...answer.listings[0]!, links: [25, 205] }] }, BEAT, WEEKEND_38);
    expect(second.listings[0]!.primaryUrls.map((p) => p.n)).toEqual([205, 25]);
  });
});

/** Run 53's Baltimore Heritage (lists: "own"): each tour's title linked to its event page on the source's own site. */
describe("a titled link on a source that lists only its own happenings", () => {
  const WEEKEND_53 = { fri: "2026-11-06", sat: "2026-11-07", sun: "2026-11-08" };
  const LIST = "https://heritage.example.test/events/";
  const TOUR = "https://heritage.example.test/event/park-pagoda-tour/";
  const capture = {
    source: "heritage",
    kind: "page",
    finalUrl: LIST,
    capturedAt: "2026-11-04T21:00:00.000Z",
    title: "Events",
    text: "Events ⟦1⟧ Events ⟦2⟧ Park Pagoda Tour Saturday, November 7, 10:00 am ⟦3⟧ Hilltop Cemetery Walk Sunday, November 8, 1:00 pm",
    links: [
      { n: 1, url: LIST, text: "Events" },
      { n: 2, url: TOUR, text: "Park Pagoda Tour" },
      { n: 3, url: "https://heritage.example.test/events/#hilltop-cemetery-walk", text: "Hilltop Cemetery Walk" },
    ],
    images: [],
  } as unknown as PageCapture;
  const answer = { listings: [{ title: "Park Pagoda Tour", startDate: "2026-11-07", startTime: "10:00", links: [], images: [], sourceText: "Park Pagoda Tour Saturday, November 7, 10:00 am" }] };

  it("takes its own site's link titled as the listing for its own page, and counts it", () => {
    const { listings, found } = validateListings(answer, capture, WEEKEND_53, { listsOwn: true });
    expect(listings[0]!.primaryUrls).toEqual([{ n: 2, url: TOUR }]);
    expect(found.titleLinks).toBe(1);
    expect(titledLink("Park Pagoda Tour", capture, true)).toEqual({ n: 2, url: TOUR });
  });

  it("takes none from a source that lists others', and never the page it read", () => {
    expect(validateListings(answer, capture, WEEKEND_53).listings[0]!.primaryUrls).toEqual([]);
    expect(titledLink("Park Pagoda Tour", capture)).toBeNull();
    // The list's own anchor is the page read, not the walk's own page.
    expect(titledLink("Hilltop Cemetery Walk", capture, true)).toBeNull();
  });

  it("is the extraction's when its source says so", async () => {
    const call = (async () => ({ json: answer, usage: null })) as never;
    expect((await extractListings(capture, WEEKEND_53, { apiKey: "k", model: "m", call, listsOwn: true })).listings[0]!.primaryUrls).toEqual([{ n: 2, url: TOUR }]);
    expect((await extractListings(capture, WEEKEND_53, { apiKey: "k", model: "m", call })).listings[0]!.primaryUrls).toEqual([]);
  });

  it("is judged again by the same rule from a kept answer", () => {
    const kept = { source: "heritage", kind: "page", extractedAt: "x", model: "m", usage: null, listings: [], dropped: { outsideWeekend: 0, badDate: 0, unknownNumbers: 0, sourceTextReplaced: 0 }, answer: { json: answer, capturedAt: capture.capturedAt } } as unknown as Parameters<typeof judgedAgain>[0];
    expect(judgedAgain(kept, capture, WEEKEND_53, { listsOwn: true })!.listings[0]!.primaryUrls).toEqual([{ n: 2, url: TOUR }]);
  });
});

/** Run 38's and run 40's SoBo Post (the manager's ruling): each picture on its own line under its listing, a source setting. */
describe("a picture under its listing, on a source that puts it there", () => {
  const WEEKEND_38 = { fri: "2026-10-30", sat: "2026-10-31", sun: "2026-11-01" };
  const SOBO = JSON.parse(readFileSync("test/fixtures/bmoretgif/sobo-pictures-under-run-38.json", "utf8")) as PageCapture;
  const UNDER = { picturesUnder: true };
  // Run 40's extraction: the football game's photo given to the shop hours below it, ⟦img 4⟧ (hand-placed) to the market below Saturday's heading.
  const FOOTBALL = { title: "Varsity Football: LESO Rams vs. Timil", startDate: "2026-10-30", startTime: "15:45", venue: "Latrobe Park, Banner Field", links: [13], images: [], sourceText: "Digital Harbor High School home game." };
  const SHOP = { title: "Extended Shop Hours, Gopomim Studio", startDate: "2026-10-30", startTime: "18:00", endTime: "22:00", venue: "Gopomim Studio", links: [14], images: [3], sourceText: "Explore the studio and browse our gallery shop." };
  const MARKET = { title: "Farmers’ Market", startDate: "2026-10-31", startTime: "07:00", endTime: "12:00", venue: "Museum of Industry pavilion", links: [16], images: [4], sourceText: "Produce, flowers and more." };
  const imagesOf = (listings: readonly { title: string; images: readonly { n: number }[] }[]) => Object.fromEntries(listings.map((l) => [l.title, l.images.map((i) => i.n)]));

  it("moves run 40's football photo from the shop hours below back to the game above it; leaves a picture under a day's heading as the model gave it", () => {
    const { listings, found } = validateListings({ listings: [FOOTBALL, SHOP, MARKET] }, SOBO, WEEKEND_38, UNDER);
    expect(imagesOf(listings)).toEqual({ "Varsity Football: LESO Rams vs. Timil": [3], "Extended Shop Hours, Gopomim Studio": [], "Farmers’ Market": [4] });
    expect(listings[0]!.images[0]!.src).toBe("https://sobopost.org/wp-content/uploads/2026/10/tep-edited-1.jpg?w=1051");
    expect(found).toEqual({ titleLinks: 0, picturesUnder: 1, picturesReassigned: 1, readDayRuns: 0, titleStops: 0 });
    // Run 38's extraction gave it to no one: the game has it the same.
    const none = validateListings({ listings: [FOOTBALL, { ...SHOP, images: [] }, MARKET] }, SOBO, WEEKEND_38, UNDER);
    expect(imagesOf(none.listings)["Varsity Football: LESO Rams vs. Timil"]).toEqual([3]);
    expect(none.found).toEqual({ titleLinks: 0, picturesUnder: 1, picturesReassigned: 0, readDayRuns: 0, titleStops: 0 });
  });

  it("is the extraction's when its source says so", async () => {
    const call = (async () => ({ json: { listings: [FOOTBALL, SHOP] }, usage: null })) as never;
    const file = await extractListings(SOBO, WEEKEND_38, { apiKey: "k", model: "m", call, picturesUnder: true });
    expect(imagesOf(file.listings)).toEqual({ "Varsity Football: LESO Rams vs. Timil": [3], "Extended Shop Hours, Gopomim Studio": [] });
    expect(file.found).toMatchObject({ picturesUnder: 1, picturesReassigned: 1 });
  });

  it("leaves a page without the setting as the model gave it", () => {
    const { listings, found } = validateListings({ listings: [FOOTBALL, SHOP, MARKET] }, SOBO, WEEKEND_38);
    expect(imagesOf(listings)).toEqual({ "Varsity Football: LESO Rams vs. Timil": [], "Extended Shop Hours, Gopomim Studio": [3], "Farmers’ Market": [4] });
    expect(found).toEqual({ titleLinks: 0, picturesUnder: 0, picturesReassigned: 0, readDayRuns: 0, titleStops: 0 });
  });

  it("keeps a listing's other pictures behind its own, and counts nothing it already had", () => {
    const { listings, found } = validateListings({ listings: [{ ...FOOTBALL, images: [4] }, { ...SHOP, images: [] }] }, SOBO, WEEKEND_38, UNDER);
    expect(imagesOf(listings)["Varsity Football: LESO Rams vs. Timil"]).toEqual([3, 4]);
    const again = validateListings({ listings: [{ ...FOOTBALL, images: [3] }, { ...SHOP, images: [] }] }, SOBO, WEEKEND_38, UNDER);
    expect(imagesOf(again.listings)["Varsity Football: LESO Rams vs. Timil"]).toEqual([3]);
    expect([found.picturesUnder, again.found.picturesUnder]).toEqual([1, 0]);
  });

  it("finds a listing's block by its title's words before a link a venue gives each of its nights", () => {
    // Two nights at the 8×10, one "Learn more" link (SoBo's ⟦12⟧), a picture under the second.
    const page = { ...SOBO, text: "Music: Verisok Street Company, The 8×10. ⟦12⟧ Learn more.\n\nMusic: Depolovik, The 8×10. ⟦12⟧ Learn more.\n\n⟦img 3⟧\n\nNext listing. ⟦14⟧" };
    const night = (title: string) => ({ title, startDate: "2026-10-30", startTime: "19:00", venue: "The 8×10", links: [12], images: [], sourceText: title });
    expect(imagesOf(validateListings({ listings: [night("Music: Verisok Street Company"), night("Music: Depolovik")] }, page, WEEKEND_38, UNDER).listings)).toEqual({ "Music: Verisok Street Company": [], "Music: Depolovik": [3] });
  });

  it("takes only a line of pictures alone, once, and a title on two lines by the one link that is its night's", () => {
    const at = (text: string, ...answers: { title: string; links: number[] }[]) =>
      imagesOf(validateListings({ listings: answers.map((x) => ({ startDate: "2026-10-30", startTime: "19:00", images: [], sourceText: x.title, ...x })) }, { ...SOBO, text }, WEEKEND_38, UNDER).listings);
    // A picture on the next listing's line is that listing's (the model's to give), not the one above.
    expect(at("Varsity Football at the park. ⟦13⟧\n\n⟦img 3⟧ Extended Shop Hours at the studio. ⟦14⟧", { title: "Varsity Football at the park", links: [13] })).toEqual({ "Varsity Football at the park": [] });
    // Two listings the model made of one line: the picture under it goes to one of them.
    expect(at("Double bill: Alpha Trio and Beta Band, the Hall. ⟦13⟧\n\n⟦img 3⟧", { title: "Alpha Trio", links: [13] }, { title: "Beta Band", links: [13] })).toEqual({ "Alpha Trio": [3], "Beta Band": [] });
    // A class on two nights under one title: its night is the line holding its own link.
    expect(at("Boo-ze Cocktail Class, the distillery. ⟦12⟧\n\nThursday ends.\n\nBoo-ze Cocktail Class, the distillery. ⟦14⟧\n\n⟦img 3⟧", { title: "Boo-ze Cocktail Class", links: [14] })).toEqual({ "Boo-ze Cocktail Class": [3] });
  });
});

/** The manager's ruling on run 40: BmoreArt stamps each ongoing run with the day it is read; Six The Musical vanished, unnamed. */
describe("a run a page stamps with the day it is read", () => {
  const WEEKEND_38 = { fri: "2026-10-30", sat: "2026-10-31", sun: "2026-11-01" };
  const BMOREART = JSON.parse(readFileSync("test/fixtures/bmoretgif/bmoreart-read-day-run-40.json", "utf8")) as PageCapture;
  // The model's answer as run 40's must have been: each run dated Thursday, no end; Thursday's clocked events.
  const run = (title: string, links: number[], occurs = "performances", startTime: string | null = null) => ({ title, startDate: "2026-10-29", startTime, links, images: [], sourceText: title, occurs });
  const answer = {
    listings: [
      run("Different Words for Happiness", [17]),
      run("Six The Musical", [19]),
      run("Mary Pufimes’s Tabukudezeka", [15], "performances", "00:00"),
      run("the serpent under’t", [21], "hours"),
      run("ZO! & Tall Black Guy featuring Rasukog Bond", [25], "once", "19:00"),
      run("KAPASIDI", [28], "performances", "19:30"),
      run("Second Floor Figure Drawing | Fall Session", [22], "once"),
    ],
  };

  it("keeps a run or an exhibition dated the day the page was read, with no clock and no end, as begun before Friday", () => {
    const { listings, dropped, found } = validateListings(answer, BMOREART, WEEKEND_38);
    expect(listings.map((l) => [l.title, l.start, l.end, l.oneWeekend])).toEqual([
      ["Different Words for Happiness", "2026-10-29", null, false],
      ["Six The Musical", "2026-10-29", null, false],
      ["the serpent under’t", "2026-10-29", null, false],
      // "All Day" given as midnight is a day with no clock (collation reads it so too).
      ["Mary Pufimes’s Tabukudezeka", "2026-10-29T00:00", null, false],
    ]);
    expect(found.readDayRuns).toBe(4);
    // Thursday's clocked shows, and a one-time workshop that day, are that day's own: dropped, and named.
    expect(dropped.outsideWeekend).toBe(3);
    expect(dropped.titles).toEqual({ outsideWeekend: ["ZO! & Tall Black Guy featuring Rasukog Bond", "KAPASIDI", "Second Floor Figure Drawing | Fall Session"], badDate: [] });
  });

  it("drops them as before when the page was read another day, and names a bad date's listing", () => {
    const monday = validateListings(answer, { ...BMOREART, capturedAt: "2026-10-26T15:00:00.000Z" }, WEEKEND_38);
    expect(monday.listings).toEqual([]);
    expect(monday.found.readDayRuns).toBe(0);
    expect(monday.dropped.titles!.outsideWeekend).toHaveLength(7);
    // An evening read, the next day in UTC, still knows its own day.
    expect(validateListings(answer, { ...BMOREART, capturedAt: "2026-10-30T01:30:00.000Z" }, WEEKEND_38).found.readDayRuns).toBe(4);
    const bad = validateListings({ listings: [{ title: "Undated", startDate: "someday", links: [], images: [], sourceText: "x" }] }, BMOREART, WEEKEND_38);
    expect(bad.dropped.titles).toEqual({ outsideWeekend: [], badDate: ["Undated"] });
  });
});

describe("a calendar's repeat on its listings", () => {
  it("carries each event's repeat and exception to its listing", () => {
    const capture = { source: "cal", kind: "gcal", url: "x", capturedAt: "x", events: [
      { uid: "a", title: "Peace Vigil", start: "2026-10-30T17:30", end: "2026-10-30T18:30", allDay: false, location: "Homewood Friends", url: null, description: null, recurs: "weekly" },
      { uid: "a", title: "Peace Vigil: a remembrance", start: "2026-10-31T17:00", end: null, allDay: false, location: "Homewood Friends", url: null, description: null, recurs: "weekly", exception: true },
      { uid: "b", title: "A rally", start: "2026-11-01T12:00", end: null, allDay: false, location: "Park", url: null, description: null },
    ] } as unknown as CalendarCapture;
    expect(calendarListings(capture, { fri: "2026-10-30", sat: "2026-10-31", sun: "2026-11-01" }).map((l) => [l.title, l.recurs ?? null, l.exception ?? false])).toEqual([
      ["Peace Vigil", "weekly", false],
      ["Peace Vigil: a remembrance", "weekly", true],
      ["A rally", null, false],
    ]);
  });
});

describe("a calendar's events", () => {
  const calendar: CalendarCapture = {
    source: "indivisible",
    kind: "gcal",
    url: "https://calendar.google.com/calendar/embed?src=x",
    capturedAt: "2026-10-23T08:00:00.000Z",
    events: [
      { uid: "a", title: "Rally", start: "2026-10-24T10:00", end: "2026-10-24T12:00", allDay: false, location: "Courthouse, Towson", url: "https://example.test/rally", description: "Bring a sign" },
      { uid: "b", title: "Canvass week", start: "2026-10-20", end: "2026-10-26", allDay: true, location: null, url: null, description: null },
    ],
  };

  it("are listings without a model call, in their own words", async () => {
    expect(calendarListings(calendar, WEEKEND)).toEqual([
      { title: "Rally", start: "2026-10-24T10:00", end: "2026-10-24T12:00", venue: "Courthouse, Towson", address: "Courthouse, Towson", primaryUrls: [{ n: 0, url: "https://example.test/rally" }], images: [], sourceText: "Rally. Bring a sign", oneWeekend: true, weekendStarts: ["2026-10-24T10:00"], occurs: "once" },
      { title: "Canvass week", start: "2026-10-20", end: "2026-10-26", venue: null, address: null, primaryUrls: [], images: [], sourceText: "Canvass week", oneWeekend: false, weekendStarts: [], occurs: "once" },
    ]);
    const out = await extractListings(calendar, WEEKEND, {
      apiKey: "k",
      model: "m",
      call: async () => {
        throw new Error("a calendar needs no model");
      },
    });
    expect(out).toMatchObject({ source: "indivisible", kind: "gcal", model: null, usage: null });
    expect(out.listings).toHaveLength(2);
  });

  /** Plan a0b6a5e: run 52's standing row for Code Collective's VAIPL event read "Power &amp; Light". */
  it("are text: a description's tags dropped and its entities decoded, a JSON feed's escaped HTML too", () => {
    // As run 52's captures hold them: Code Collective's JSON feed escapes its HTML; the Indivisible calendar's is raw.
    expect(calendarText("Every Friday at noon tune into Virginia Interfaith Power &amp; Light's Facebook Live")).toBe("Every Friday at noon tune into Virginia Interfaith Power & Light's Facebook Live");
    expect(calendarText("&lt;p&gt;Take advantage of family-friendly fiber arts.&lt;/p&gt;&lt;p&gt;Ages 8&amp;amp;up&lt;/p&gt;")).toBe("Take advantage of family-friendly fiber arts. Ages 8&up");
    expect(calendarText('<a href="https://actionnetwork.test/events/stop-the-arch">Protect our History</a>: Stop the Arch.<br>Bring a sign<br/>and water')).toBe("Protect our History: Stop the Arch. Bring a sign and water");
    expect(calendarText("Cost: $40<br>Contact: the desk")).toBe("Cost: $40 Contact: the desk");
    // A word that only looks like a tag stays.
    expect(calendarText("Ages 5 &lt; 12 welcome")).toBe("Ages 5 < 12 welcome");
    const listed = calendarListings({ ...calendar, events: [{ ...calendar.events[0]!, title: "Rock &amp; Roll", description: "&lt;b&gt;Loud&lt;/b&gt;" }] }, WEEKEND)[0]!;
    expect([listed.title, listed.sourceText]).toEqual(["Rock & Roll", "Rock & Roll. Loud"]);
    // Its own page is still read off the description as given.
    expect(listed.primaryUrls).toEqual([{ n: 0, url: "https://example.test/rally" }]);
  });
});

describe("a calendar event's own page", () => {
  it("is its URL, else the first link in its description that is a page, never the calendar's or a meeting's", () => {
    expect(eventUrl({ url: "https://org.test/rally", description: "https://other.test/x" })).toBe("https://org.test/rally");
    expect(eventUrl({ url: null, description: 'RSVP: <a href="https://www.mobilize.test/e/1">here</a>.' })).toBe("https://www.mobilize.test/e/1");
    expect(eventUrl({ url: null, description: "Details (https://org.test/canvass)." })).toBe("https://org.test/canvass");
    expect(eventUrl({ url: "https://www.google.com/calendar/event?eid=abc", description: "Join https://us02web.zoom.us/j/123 or https://meet.google.com/x then https://org.test/phone-bank" })).toBe("https://org.test/phone-bank");
    expect(eventUrl({ url: "javascript:alert(1)", description: "no link" })).toBeNull();
    expect(eventUrl({ url: null, description: null })).toBeNull();
  });
});

describe("one call per page", () => {
  let dir: string;
  beforeEach(() => (dir = mkdtempSync(join(tmpdir(), "bmoretgif-listings-"))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("asks once with the schema and the block's model, records the usage, and the file round-trips", async () => {
    const calls: { model: string; schema?: object; system: string }[] = [];
    const out = await extractListings(capture, WEEKEND, {
      apiKey: "k",
      model: "gemini-2.5-flash",
      now: () => new Date("2026-10-23T08:05:00Z"),
      call: async (call) => {
        calls.push({ model: call.model, ...(call.schema ? { schema: call.schema } : {}), system: call.system });
        return { json: { listings: [{ title: "Opening night", startDate: "2026-10-23", startTime: "19:00", links: [1], images: [1], sourceText: "Opening night at the Gallery Friday October 23 at 7 pm" }] }, usage: { promptTokens: 1, outputTokens: 2, thinkingTokens: 3 }, latencyMs: 4 };
      },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ model: "gemini-2.5-flash", schema: LISTINGS_SCHEMA });
    expect(out).toMatchObject({ source: "bmoreart", kind: "page", model: "gemini-2.5-flash", extractedAt: "2026-10-23T08:05:00.000Z", usage: { promptTokens: 1, outputTokens: 2, thinkingTokens: 3 } });
    // The model's answer as it came, and the read it judged, kept for a reuse to judge again.
    expect(out.answer).toEqual({ json: { listings: [expect.objectContaining({ title: "Opening night" })] }, capturedAt: capture.capturedAt });
    const files = new BmoretgifFiles(dir);
    files.writeListings(WEEKEND.fri, out);
    expect(files.readListings(WEEKEND.fri, "bmoreart")).toEqual(out);
  });
});

/** The manager's ruling on run 42: nine BmoreArt listings with one clock and no end were dropped as ending before they began. */
describe("an end that is a bare date on a clocked start's own day", () => {
  type Row = { title: string; line: string; startDate: string; startTime: string; endDate: string; endTime: null; links: number[] };
  const FIX = JSON.parse(readFileSync("test/fixtures/bmoretgif/bmoreart-bare-end-run-42.json", "utf8")) as { capturedAt: string; weekend: { fri: string; sat: string; sun: string }; links: { n: number; url: string; text: string }[]; listings: Row[] };
  const page: PageCapture = {
    ...capture,
    source: "bmoreart",
    capturedAt: FIX.capturedAt,
    text: FIX.listings.map((l) => `${l.line}\n\n⟦${l.links[0]}⟧ ${l.title}`).join("\n\n"),
    links: FIX.links,
    images: [],
  };

  it("is no end time: run 42's nine are kept, Breakfast with the Animals and Black Brilliance among them", () => {
    const { listings, dropped } = validateListings({ listings: FIX.listings }, page, FIX.weekend);
    expect(dropped.badDate).toBe(0);
    expect(listings.map((l) => l.title).sort()).toEqual(FIX.listings.map((l) => l.title).sort());
    expect(listings.find((l) => l.title.startsWith("Breakfast with the Animals"))).toMatchObject({ start: "2026-10-31T09:00", end: null });
    expect(listings.find((l) => l.title.startsWith("Black Brilliance"))).toMatchObject({ start: "2026-10-31T12:00", end: null });
    expect(listings.every((l) => l.end === null)).toBe(true);
  });

  it("leaves every other end as it was: one with its time, one on a later day, a timeless start's, and a real end before the start", () => {
    const one = (more: object) => validateListings({ listings: [{ ...FIX.listings[3]!, ...more }] }, page, FIX.weekend);
    expect(one({ endTime: "11:00" }).listings[0]).toMatchObject({ start: "2026-10-31T09:00", end: "2026-10-31T11:00" });
    expect(one({ endDate: "2026-11-01" }).listings[0]).toMatchObject({ end: "2026-11-01" });
    expect(one({ startTime: null }).listings[0]).toMatchObject({ start: "2026-10-31", end: "2026-10-31" });
    expect(one({ endTime: "08:00" }).dropped.titles!.badDate).toEqual(["Breakfast with the Animals presented by Constellation"]);
  });
});

/** The manager's ruling on run 42: Power Plant Live!'s Halloween page, linked as /Halloween and /halloween. */
describe("one page", () => {
  it("is one by its host and path, their case aside, its query kept", () => {
    expect(samePageAs("https://powerplantlive.com/Halloween", "https://powerplantlive.com/halloween")).toBe(true);
    expect(samePageAs("https://www.PowerPlantLive.com/Halloween/", "http://powerplantlive.com/halloween")).toBe(true);
    expect(samePageAs("https://powerplantlive.com/halloween", "https://powerplantlive.com/halloween-rally")).toBe(false);
    expect(samePageAs("https://club.test/e?id=A", "https://club.test/e?id=a")).toBe(false);
  });
});

/** The manager's ruling on run 43: 33 of 119 titles kept the full stop of Showplace's "Title. time, price @ venue" line. */
describe("a title's trailing full stop", () => {
  type Row = { title: string; line: string; startDate: string; startTime: string | null };
  const FIX = JSON.parse(readFileSync("test/fixtures/bmoretgif/showplace-title-stops-run-43.json", "utf8")) as { capturedAt: string; weekend: { fri: string; sat: string; sun: string }; listings: Row[] };
  const page: PageCapture = { ...capture, source: "voporomumakez", capturedAt: FIX.capturedAt, text: FIX.listings.map((l) => l.line).join("\n\n"), links: [], images: [] };

  it("goes from run 43's Showplace titles, each then its line's words before the stop (The Boo Bee's line has a comma)", () => {
    const { listings, found } = validateListings({ listings: FIX.listings.map((l) => ({ ...l, links: [], images: [], sourceText: l.line })) }, page, FIX.weekend);
    expect(listings).toHaveLength(FIX.listings.length);
    expect(found.titleStops).toBe(FIX.listings.filter((l) => l.title.endsWith(".")).length);
    expect(listings.filter((l) => l.title.endsWith("."))).toEqual([]);
    for (const l of listings) expect(FIX.listings.some((row) => row.line.startsWith(`${l.title}. `) || row.line.startsWith(`${l.title}, `))).toBe(true);
    const titles = new Set(listings.map((l) => l.title));
    for (const title of ["Horror Sip and Paint", "Bike Party", "Zibomat Kosizil", "Swing Night", "Leftover Salmon", "Balemim Dudenolilekok", "Fright Night Screening (“Night of the Living Dead”)", "Father Fuvot + T.A.T. Album Release w/ Pilot Nuzinod, Joint Operation, Full Scope, +MORE", "If You Like Me… You’re Going To Love My Friends", "Zav Zine"]) {
      expect(titles).toContain(title);
    }
  });

  it("stays on an ellipsis, an initial, a dotted acronym and a short abbreviation, and only one goes", () => {
    expect(withoutStop("Horror Sip and Paint.")).toBe("Horror Sip and Paint");
    expect(withoutStop("Halloween Cover Show w/ GUM, Dead Boys, KEG Tirikugebes, The Cranberries.")).toBe("Halloween Cover Show w/ GUM, Dead Boys, KEG Tirikugebes, The Cranberries");
    expect(withoutStop("Smorgasbord! (Karaoke & Painting).")).toBe("Smorgasbord! (Karaoke & Painting)");
    expect(withoutStop("Open Mic .")).toBe("Open Mic");
    expect(withoutStop("Wait for it...")).toBe("Wait for it...");
    expect(withoutStop("Wait for it…")).toBe("Wait for it…");
    expect(withoutStop('DJ SHANNELL "SHAZZLE" B.')).toBe('DJ SHANNELL "SHAZZLE" B.');
    expect(withoutStop("Album Release w/ T.A.T.")).toBe("Album Release w/ T.A.T.");
    expect(withoutStop("Live at the Lab w/ Harry Connick Jr.")).toBe("Live at the Lab w/ Harry Connick Jr.");
    expect(withoutStop("Mixtape Vol.")).toBe("Mixtape Vol.");
    expect(withoutStop("A Vol.can Night.")).toBe("A Vol.can Night");
    expect(withoutStop("Party.")).toBe("Party");
    expect(withoutStop("Party..")).toBe("Party.");
    expect(withoutStop("No stop here")).toBe("No stop here");
  });

  it("leaves a title that is only a stop no title at all", () => {
    const { listings, dropped, found } = validateListings({ listings: [{ title: ".", startDate: "2026-10-30", links: [], images: [], sourceText: "" }] }, page, FIX.weekend);
    expect(listings).toEqual([]);
    expect(dropped.titles!.badDate).toEqual(["(no title)"]);
    expect(found.titleStops).toBe(1);
  });
});

/** The manager's ruling on run 44: a kept file reused by its capture's hash is judged again from the model's kept answer. */
describe("a kept file judged again", () => {
  const run = { title: "Six The Musical.", startDate: "2026-10-22", startTime: null, occurs: "performances", links: [2], images: [], sourceText: "Six The Musical" };
  const answer = { json: { listings: [run] }, capturedAt: "2026-10-22T20:00:00.000Z" };
  const kept = { source: "bmoreart", kind: "page" as const, extractedAt: "2026-10-22T20:00:01.000Z", model: "m", usage: null, listings: [], dropped: { outsideWeekend: 0, badDate: 0, unknownNumbers: 0, sourceTextReplaced: 0 }, answer };

  it("by today's rules, against the read the answer was given for: a read-day run read on Thursday is kept on Saturday's reuse", () => {
    const again = judgedAgain(kept, { ...capture, capturedAt: "2026-10-24T15:00:00.000Z" }, WEEKEND)!;
    expect(again.listings.map((l) => [l.title, l.start])).toEqual([["Six The Musical", "2026-10-22"]]);
    expect(again.found).toMatchObject({ titleStops: 1, readDayRuns: 1 });
    expect([again.extractedAt, again.model, again.answer]).toEqual([kept.extractedAt, "m", answer]);
    // The same answer judged as a Saturday read would be is outside the weekend.
    expect(validateListings(answer.json, { ...capture, capturedAt: "2026-10-24T15:00:00.000Z" }, WEEKEND).dropped.outsideWeekend).toBe(1);
  });

  it("is nothing for a page's file that keeps no answer, and a calendar's listings made again", () => {
    const { answer: _none, ...unanswered } = kept;
    expect(judgedAgain(unanswered, capture, WEEKEND)).toBeNull();
    const calendar = { source: "cal", kind: "gcal", url: "https://cal.test", capturedAt: "2026-10-22T00:00:00.000Z", events: [] } as unknown as CalendarCapture;
    expect(judgedAgain({ ...unanswered, source: "cal", kind: "gcal", listings: [{ title: "stale" }] as never }, calendar, WEEKEND)?.listings).toEqual(calendarListings(calendar, WEEKEND));
  });
});
