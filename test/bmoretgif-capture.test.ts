/**
 * M40 piece 1: bmoreTGIF's sources and their capture, without a browser.
 *
 * Pinned: the source shape and what the loader refuses; the weekend an issue
 * is for; the ICS read down to the weekend (zones, whole days, recurrence,
 * exceptions, moved and cancelled occurrences); what makes a page one of dated
 * listings; and the calendar locator — the remembered page, the seed, then the
 * home page and at most two hops by link number, never a link the page did
 * not show, a wall stopping it, and what worked remembered.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bmoretgifSourceProblems, bmoretgifSourcesSchema, calendarIdOf, readerPage, type BmoretgifSource } from "../src/bmoretgif/sources.ts";
import { inWeekend, weekendFor } from "../src/bmoretgif/weekend.ts";
import { calendarEventsIn, icsUrlFor, recurrenceOf, utcToLocal, zonedToUtc } from "../src/bmoretgif/ics.ts";
import { datedListingsShownExpression, hasDatedListings, signatureOf, type TgifExtracted } from "../src/bmoretgif/extract.ts";
import { captureTgifSource, hopPrompt, MemoryNav, SEED_TEXT_CHARS, syndicatedPicks, trackerDestination, type HopChooser } from "../src/bmoretgif/capture.ts";
import { isTracker, resolveTrackers, unwrapped } from "../src/bmoretgif/newsletter.ts";
import { BmoretgifFiles, type PageCapture } from "../src/bmoretgif/files.ts";
import { absent, held } from "./docs-here.ts";

const TZ = "America/New_York";

describe("the sources", () => {
  const source = (over: Partial<BmoretgifSource> = {}): BmoretgifSource => ({ id: "bmoreart", label: "BmoreArt", profile: "anon", url: "https://bmoreart.com/events", kind: "page", ...over });

  it("take {id, label, profile, url, kind}, nothing else, ids once", () => {
    expect(bmoretgifSourcesSchema.parse([source()])).toEqual([source()]);
    expect(() => bmoretgifSourcesSchema.parse([{ ...source(), extra: 1 }])).toThrow();
    expect(() => bmoretgifSourcesSchema.parse([source({ id: "Bmore Art" })])).toThrow();
    expect(() => bmoretgifSourcesSchema.parse([source({ kind: "podcast" as never })])).toThrow();
    expect(() => bmoretgifSourcesSchema.parse([source({ url: "ftp://bmoreart.com/" })])).toThrow();
    expect(() => bmoretgifSourcesSchema.parse([source(), source()])).toThrow(/listed twice/);
  });

  /** Plan 9987ed3: `home`, where readers are sent to credit a curator whose capture has no page of its own. */
  it("take a home that readers can open, never a feed, an API or an embed", () => {
    expect(bmoretgifSourcesSchema.parse([source({ home: "https://www.waterfrontpartnership.org/events" })])[0]!.home).toBe("https://www.waterfrontpartnership.org/events");
    for (const home of ["ftp://bmoreart.com/", "not a url", "https://app.proxi.co/api/public/events/1/feed.ics", "https://showplace.test/rss", "https://site.test/feed/", "https://site.test/wp-json/tribe/events", "https://api.site.test/events", "https://site.test/events.json", "https://widget.test/embed/calendar"]) {
      expect(() => bmoretgifSourcesSchema.parse([source({ home })]), home).toThrow(/readers can open/);
    }
    // A public Google Calendar's own address is the calendar shown whole: a reader's page; another embed is not.
    expect(readerPage("https://calendar.google.com/calendar/embed?src=abc%40group.calendar.google.com")).toBe(true);
    expect(readerPage("https://calendar.google.com/calendar/embed")).toBe(false);
    expect(readerPage("https://example.test/calendar/embed?src=x")).toBe(false);
    expect(readerPage("https://baltimorebeat.com/baltimore-events-10-21-26-11-4-26/")).toBe(true);
    expect(readerPage("https://baltshowplace.tumblr.com/post/828965890506866688")).toBe(true);
  });

  /** The manager's ruling on run 45: a feed's curator names its icon (Balt Show Place's Tumblr avatar). */
  it("take whose happenings they list: their own, or by its absence others' too", () => {
    expect(bmoretgifSourcesSchema.parse([source({ lists: "own" })])[0]!.lists).toBe("own");
    expect(bmoretgifSourcesSchema.parse([source({})])[0]!.lists).toBeUndefined();
    expect(() => bmoretgifSourcesSchema.parse([source({ lists: "others" } as never)])).toThrow();
  });

  it("take whether their words are a description's: never, or by its absence they are (a5c0cfd)", () => {
    expect(bmoretgifSourcesSchema.parse([source({ words: "never" })])[0]!.words).toBe("never");
    expect(bmoretgifSourcesSchema.parse([source({})])[0]!.words).toBeUndefined();
    expect(() => bmoretgifSourcesSchema.parse([source({ words: "sometimes" } as never)])).toThrow();
  });

  it("take a curation sentence, never an empty one", () => {
    expect(bmoretgifSourcesSchema.parse([source({ curation: "Hand-compiled by a named volunteer." })])[0]!.curation).toBe("Hand-compiled by a named volunteer.");
    expect(() => bmoretgifSourcesSchema.parse([source({ curation: "" })])).toThrow();
  });

  it("take render: late, and nothing else for it", () => {
    expect(bmoretgifSourcesSchema.parse([source({ render: "late" })])[0]!.render).toBe("late");
    expect(() => bmoretgifSourcesSchema.parse([source({ render: "early" as never })])).toThrow();
  });

  it("take an icon by its http(s) address", () => {
    const icon = "https://api.tumblr.com/v2/blog/baltshowplace.tumblr.com/avatar/128";
    expect(bmoretgifSourcesSchema.parse([source({ kind: "rss", url: "https://baltshowplace.tumblr.com/rss", icon })])[0]!.icon).toBe(icon);
    for (const bad of ["ftp://site.test/icon.png", "not a url", "data:image/png;base64,AAAA"]) expect(() => bmoretgifSourcesSchema.parse([source({ icon: bad })]), bad).toThrow();
  });

  it("are refused for an unknown profile, a calendar with no id, or a newsletter on a signed-in profile", () => {
    const profiles = [{ id: "anon" }, { id: "baltimorebanner" }];
    expect(bmoretgifSourceProblems([source()], profiles)).toEqual([]);
    expect(bmoretgifSourceProblems([source({ profile: "nobody" })], profiles)[0]).toMatch(/profile "nobody", which is not configured/);
    expect(bmoretgifSourceProblems([source({ id: "indivisible", kind: "gcal", url: "https://indivisible-baltimorecounty.org/events" })], profiles)[0]).toMatch(/names no calendar/);
    expect(bmoretgifSourceProblems([source({ id: "odette", kind: "newsletter", profile: "baltimorebanner" })], profiles)[0]).toMatch(/must be anon/);
    expect(bmoretgifSourceProblems([source({ id: "feed", kind: "rss", url: "http://showplace.test/rss" })], profiles)[0]).toMatch(/must be https/);
    expect(bmoretgifSourceProblems([source({ id: "feed", kind: "ics", url: "https://cal.test/feed.ics", profile: "baltimorebanner" })], profiles)[0]).toMatch(/profile must be anon/);
    expect(bmoretgifSourceProblems([source({ id: "feed", kind: "ics", url: "https://cal.test/feed.ics" })], profiles)).toEqual([]);
  });

  it("name a calendar by its embed's src, or by its ICS address", () => {
    expect(calendarIdOf("https://calendar.google.com/calendar/embed?src=abc123%40group.calendar.google.com&ctz=America%2FNew_York")).toBe("abc123@group.calendar.google.com");
    expect(calendarIdOf("https://calendar.google.com/calendar/ical/abc123%40group.calendar.google.com/public/basic.ics")).toBe("abc123@group.calendar.google.com");
    expect(calendarIdOf("https://example.test/calendar/embed?src=x")).toBeNull();
    expect(icsUrlFor("abc123@group.calendar.google.com")).toBe("https://calendar.google.com/calendar/ical/abc123%40group.calendar.google.com/public/basic.ics");
  });
});

describe("the weekend", () => {
  const at = (iso: string) => weekendFor(new Date(iso), TZ);
  it("is the coming one, this Friday on a Friday, and this one on a Saturday or Sunday, by the local day", () => {
    expect(at("2026-10-19T15:00:00Z")).toEqual({ fri: "2026-10-23", sat: "2026-10-24", sun: "2026-10-25" }); // Monday
    expect(at("2026-10-23T08:00:00Z")).toEqual({ fri: "2026-10-23", sat: "2026-10-24", sun: "2026-10-25" }); // Friday 04:00 local
    expect(at("2026-10-24T15:00:00Z").fri).toBe("2026-10-23"); // Saturday
    expect(at("2026-10-25T15:00:00Z").fri).toBe("2026-10-23"); // Sunday
    // 02:00 UTC on Saturday is 22:00 Friday in New York: still that Friday's weekend.
    expect(at("2026-10-24T02:00:00Z").fri).toBe("2026-10-23");
    // 03:00 UTC on Monday is 23:00 Sunday: still that weekend; an hour later it is Monday and the next.
    expect(at("2026-10-26T03:00:00Z").fri).toBe("2026-10-23");
    expect(at("2026-10-26T05:00:00Z").fri).toBe("2026-10-30");
    expect(inWeekend("2026-10-25", at("2026-10-19T15:00:00Z"))).toBe(true);
    expect(inWeekend("2026-10-26", at("2026-10-19T15:00:00Z"))).toBe(false);
  });
});

describe("a public calendar's ICS", () => {
  const weekend = { fri: "2026-10-23", sat: "2026-10-24", sun: "2026-10-25" };
  const ics = (...events: string[]) =>
    ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Google Inc//Google Calendar 70.9054//EN", ...events, "END:VCALENDAR"].join("\r\n");
  const ev = (...lines: string[]) => ["BEGIN:VEVENT", ...lines, "END:VEVENT"].join("\r\n");

  it("converts zones between wall time and instants, across a DST change", () => {
    expect(utcToLocal(zonedToUtc({ y: 2026, m: 10, d: 24, h: 19, min: 0 }, TZ), TZ)).toBe("2026-10-24T19:00");
    expect(utcToLocal(Date.UTC(2026, 9, 24, 23, 0), TZ)).toBe("2026-10-24T19:00");
    // 1 November 2026 is the fall-back day: 07:00Z is 02:00 EDT→01:00 EST… past it, 15:00Z is 10:00 EST.
    expect(utcToLocal(Date.UTC(2026, 10, 1, 15, 0), TZ)).toBe("2026-11-01T10:00");
  });

  it("reads a zoned time, a UTC time, a whole day, folded lines and escapes, and keeps only the weekend", () => {
    const events = calendarEventsIn(
      ics(
        ev("UID:a", "SUMMARY:Rally at the courthouse", "DTSTART;TZID=America/New_York:20261024T100000", "DTEND;TZID=America/New_York:20261024T120000", "LOCATION:401 Bosley Ave\\, Towson", "DESCRIPTION:Bring a sign\\nand water"),
        ev("UID:b", "SUMMARY:Phone bank", "DTSTART:20261023T223000Z", "DTEND:20261024T003000Z"),
        ev("UID:c", "SUMMARY:Canvass weekend", "DTSTART;VALUE=DATE:20261024", "DTEND;VALUE=DATE:20261026"),
        ev("UID:d", "SUMMARY:Last week", "DTSTART;TZID=America/New_York:20261017T100000"),
        ev("UID:e", "SUMMARY:Next week", "DTSTART;TZID=America/New_York:20261031T100000"),
        ev("UID:f", "SUMMARY:A very long title that the calendar fol", " ded onto a second line", "DTSTART;TZID=America/New_York:20261025T150000"),
      ),
      weekend,
      TZ,
    );
    expect(events.map((e) => [e.uid, e.title, e.start, e.end, e.allDay])).toEqual([
      ["b", "Phone bank", "2026-10-23T18:30", "2026-10-23T20:30", false],
      ["c", "Canvass weekend", "2026-10-24", "2026-10-25", true],
      ["a", "Rally at the courthouse", "2026-10-24T10:00", "2026-10-24T12:00", false],
      ["f", "A very long title that the calendar folded onto a second line", "2026-10-25T15:00", null, false],
    ]);
    expect(events.find((e) => e.uid === "a")).toMatchObject({ location: "401 Bosley Ave, Towson", description: "Bring a sign\nand water" });
  });

  it("expands weekly and monthly recurrences into the weekend, less EXDATEs, moved and cancelled occurrences", () => {
    const events = calendarEventsIn(
      ics(
        // Every Saturday since March, at 9 local time, through the DST changes.
        ev("UID:weekly", "SUMMARY:Saturday standout", "DTSTART;TZID=America/New_York:20260307T090000", "RRULE:FREQ=WEEKLY;BYDAY=SA"),
        // First Friday of the month: 2 Oct, 6 Nov — none this weekend.
        ev("UID:first-friday", "SUMMARY:First Friday", "DTSTART;TZID=America/New_York:20260102T180000", "RRULE:FREQ=MONTHLY;BYDAY=1FR"),
        // Fourth Friday: 23 Oct.
        ev("UID:fourth-friday", "SUMMARY:Fourth Friday", "DTSTART;TZID=America/New_York:20260123T180000", "RRULE:FREQ=MONTHLY;BYDAY=4FR"),
        // Daily, ended before the weekend.
        ev("UID:ended", "SUMMARY:Ended", "DTSTART;TZID=America/New_York:20261001T080000", "RRULE:FREQ=DAILY;UNTIL=20261010T120000Z"),
        // Every Sunday, but not this one.
        ev("UID:skipped", "SUMMARY:Skipped Sunday", "DTSTART;TZID=America/New_York:20260104T110000", "RRULE:FREQ=WEEKLY", "EXDATE;TZID=America/New_York:20261025T110000"),
        // Every Friday at 7, this one moved to 8.
        ev("UID:moved", "SUMMARY:Friday meeting", "DTSTART;TZID=America/New_York:20260102T190000", "RRULE:FREQ=WEEKLY"),
        ev("UID:moved", "SUMMARY:Friday meeting (moved)", "RECURRENCE-ID;TZID=America/New_York:20261023T190000", "DTSTART;TZID=America/New_York:20261023T200000"),
        ev("UID:cancelled", "SUMMARY:Called off", "STATUS:CANCELLED", "DTSTART;TZID=America/New_York:20261024T130000"),
      ),
      weekend,
      TZ,
    );
    expect(events.map((e) => [e.uid, e.title, e.start])).toEqual([
      ["fourth-friday", "Fourth Friday", "2026-10-23T18:00"],
      ["moved", "Friday meeting (moved)", "2026-10-23T20:00"],
      ["weekly", "Saturday standout", "2026-10-24T09:00"],
    ]);
  });
});

describe("dated listings", () => {
  it("are a few links among date and time words", () => {
    const listing = { text: "Fri Oct 23, 7pm — Opening ⟦1⟧. Sat, October 24th 2 p.m. ⟦2⟧. Sun 10/25 at 11:30 am ⟦3⟧.", links: [1, 2, 3].map((n) => ({ n, url: `https://x.test/e/${n}`, text: "e" })), images: [] };
    expect(signatureOf(listing)).toEqual({ links: 3, images: 0, dated: 9 });
    expect(hasDatedListings(signatureOf(listing))).toBe(true);
    const about = { text: "About us ⟦1⟧ Contact ⟦2⟧ Donate ⟦3⟧. We were founded in 1998.", links: listing.links, images: [] };
    expect(hasDatedListings(signatureOf(about))).toBe(false);
  });
});

/* ---------- the locator, with a fake reader ---------- */

const WEEKEND = { fri: "2026-10-23", sat: "2026-10-24", sun: "2026-10-25" };
const DATED = "Fri Oct 23 7pm Opening. Sat Oct 24 2pm Talk. Sun Oct 25 noon Tour. Sat 10/24 6 p.m. Party.";

function page(url: string, text: string, links: string[] = []): TgifExtracted {
  return { title: url, finalUrl: url, text: `${text} ${links.map((_, i) => `⟦${i + 1}⟧`).join(" ")}`, links: links.map((to, i) => ({ n: i + 1, url: to, text: `link ${i + 1}` })), images: [] };
}

let dir: string;
let files: BmoretgifFiles;
let reads: string[];
let site: Map<string, TgifExtracted | "walled" | "failed">;
const registry = { profile: (id: string) => ({ id, enabled: true }), supervisor: () => null } as never;
const read = (async (_registry: unknown, _profile: string, url: string) => {
  reads.push(url);
  const found = site.get(url);
  if (found === "walled") return { ok: false, error: { code: "challenge", message: "a wall" } };
  if (!found || found === "failed") return { ok: false, error: { code: "upstream", message: "not found" } };
  return { ok: true, finalUrl: found.finalUrl, title: found.title, warnings: [], extracted: found };
}) as never;

function deps(chooseHop: HopChooser, nav = new MemoryNav()) {
  return { registry, files, nav, chooseHop, timeZone: TZ, read, now: () => new Date("2026-10-23T08:00:00Z") };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "bmoretgif-"));
  files = new BmoretgifFiles(dir);
  reads = [];
  site = new Map();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("the calendar locator, for a standing events page", () => {
  const source: BmoretgifSource = { id: "venue", label: "The Venue", profile: "anon", url: "https://venue.test/whats-on", kind: "page" };
  const never: HopChooser = async () => {
    throw new Error("asked when it need not be");
  };

  it("takes the seed when it holds dated listings, asks nothing, and remembers it", async () => {
    site.set(source.url, page(source.url, DATED, ["https://venue.test/e/1", "https://venue.test/e/2", "https://venue.test/e/3"]));
    const nav = new MemoryNav();
    const out = await captureTgifSource(deps(never, nav), source, WEEKEND);
    expect(out.state).toBe("ok");
    expect(reads).toEqual([source.url]);
    expect(nav.get("venue")).toMatchObject({ url: source.url, signature: { links: 3 } });
    const written = files.readCapture(WEEKEND.fri, "venue") as PageCapture;
    expect(written).toMatchObject({ kind: "page", hops: [source.url], dated: true, url: source.url });
  });

  it("keeps the page's declared icon, for collation by the source's newest capture; null when it declares none", async () => {
    site.set(source.url, { ...page(source.url, DATED, ["https://venue.test/e/1", "https://venue.test/e/2", "https://venue.test/e/3"]), icon: "https://venue.test/wp-content/uploads/favicon1.png" });
    expect((await captureTgifSource(deps(never), source, WEEKEND)).state).toBe("ok");
    expect((files.readCapture(WEEKEND.fri, "venue") as PageCapture).icon).toBe("https://venue.test/wp-content/uploads/favicon1.png");
    expect((files.latestCapture("venue") as PageCapture).icon).toBe("https://venue.test/wp-content/uploads/favicon1.png");

    // The page is asked to load its declared icon itself, so the tab's own network holds it (the manager's ruling on run 45).
    const expressions: string[] = [];
    const asking = (async (r: unknown, p: string, url: string, settle: string, options: { extract?: string }) => (expressions.push(options.extract ?? ""), (read as (...a: unknown[]) => unknown)(r, p, url, settle, options))) as never;
    expect((await captureTgifSource({ ...deps(never), read: asking, fresh: true }, source, WEEKEND)).state).toBe("ok");
    expect(expressions).toHaveLength(1);
    expect(expressions[0]).toContain('"loadIcon":true');

    // A page that declares none, or only an address that is not http(s), has none.
    for (const [id, icon] of [["plain", undefined], ["inline", "data:,"]] as const) {
      site.set(source.url, { ...page(source.url, DATED, ["https://venue.test/e/1", "https://venue.test/e/2", "https://venue.test/e/3"]), ...(icon ? { icon } : {}) });
      expect((await captureTgifSource(deps(never), { ...source, id }, WEEKEND)).state).toBe("ok");
      expect((files.readCapture(WEEKEND.fri, id) as PageCapture).icon).toBeNull();
    }
  });

  it("reads the seed first, and the remembered page when the seed holds no listings (the manager's ruling on run 45)", async () => {
    const listed = ["https://venue.test/e/1", "https://venue.test/e/2", "https://venue.test/e/3"];
    // Baltimore Brew's: the home page remembered, its article dates passing for listings; the seed works.
    const nav = new MemoryNav();
    nav.set("venue", { url: "https://venue.test/", signature: { links: 61, images: 27, dated: 8 }, lastOk: "x" });
    site.set("https://venue.test/", page("https://venue.test/", DATED, ["https://venue.test/news/1", "https://venue.test/news/2", "https://venue.test/news/3"]));
    site.set(source.url, page(source.url, DATED, listed));
    expect((await captureTgifSource(deps(never, nav), source, WEEKEND)).state).toBe("ok");
    expect(reads).toEqual([source.url]);
    expect(nav.get("venue")?.url).toBe(source.url);
    // A seed taken keeps no words of it beside its try.
    expect((files.readCapture(WEEKEND.fri, "venue") as PageCapture).tries![0]).not.toHaveProperty("text");
    // A seed gone stale (moved, or no listings): the remembered page, read second.
    reads = [];
    const moved = new MemoryNav();
    moved.set("venue", { url: "https://venue.test/calendar", signature: { links: 3, images: 0, dated: 9 }, lastOk: "x" });
    site.set(source.url, page(source.url, "We moved our calendar."));
    site.set("https://venue.test/calendar", page("https://venue.test/calendar", DATED, listed));
    expect((await captureTgifSource({ ...deps(never, moved), fresh: true }, source, WEEKEND)).state).toBe("ok");
    expect(reads).toEqual([source.url, "https://venue.test/calendar"]);
    expect(moved.get("venue")?.url).toBe("https://venue.test/calendar");
    // A seed that fails to read: the remembered page all the same.
    reads = [];
    site.set(source.url, "failed");
    expect((await captureTgifSource({ ...deps(never, moved), fresh: true }, source, WEEKEND)).state).toBe("ok");
    expect(reads).toEqual([source.url, "https://venue.test/calendar"]);
    // A walled seed stops the source: its remembered page is not read around the wall.
    reads = [];
    site.set(source.url, "walled");
    expect((await captureTgifSource({ ...deps(never, moved), fresh: true }, source, WEEKEND)).state).toBe("walled");
    expect(reads).toEqual([source.url]);
  });

  /** The manager's ruling on run 46: Baltimore Brew's seed lost in 2 s for a reason kept nowhere; Code Collective's cards drawn late. */
  it("keeps each read's outcome on the capture, and asks a late-drawing page's scroll to wait for its listings", async () => {
    const options: { url: string; scrollUntil?: string }[] = [];
    const recording = (async (r: unknown, p: string, url: string, settle: string, o: { scrollUntil?: string }) => (options.push({ url, ...(o.scrollUntil ? { scrollUntil: o.scrollUntil } : {}) }), (read as (...a: unknown[]) => unknown)(r, p, url, settle, o))) as never;
    const nav = new MemoryNav();
    nav.set("venue", { url: "https://venue.test/calendar", signature: { links: 3, images: 0, dated: 9 }, lastOk: "x" });
    site.set(source.url, "failed");
    site.set("https://venue.test/calendar", page("https://venue.test/calendar", DATED, ["https://venue.test/e/1", "https://venue.test/e/2", "https://venue.test/e/3"]));
    expect((await captureTgifSource({ ...deps(never, nav), read: recording }, source, WEEKEND)).state).toBe("ok");
    expect((files.readCapture(WEEKEND.fri, "venue") as PageCapture).tries).toEqual([
      { url: source.url, ok: false, state: "failed", reason: "not found" },
      { url: "https://venue.test/calendar", ok: true, signature: { links: 3, images: 0, dated: 11 } },
    ]);
    // A seed read that held no dated listings keeps its words, cut (the manager's ruling on run 47); a page taken, none.
    const shell = `Calendar ⟦1⟧ ⟦2⟧ Error loading events. Please try again. ${"x".repeat(3000)}`;
    site.set(source.url, page(source.url, shell, ["https://venue.test/a", "https://venue.test/b"]));
    expect((await captureTgifSource({ ...deps(never, nav), fresh: true }, source, WEEKEND)).state).toBe("ok");
    const [seed, taken] = (files.readCapture(WEEKEND.fri, "venue") as PageCapture).tries!;
    expect(seed).toMatchObject({ url: source.url, ok: true, signature: { links: 2, dated: 0 } });
    expect((seed as { text: string }).text).toHaveLength(SEED_TEXT_CHARS);
    expect((seed as { text: string }).text.startsWith("Calendar ⟦1⟧ ⟦2⟧ Error loading events. Please try again.")).toBe(true);
    expect(taken).not.toHaveProperty("text");
    // Not asked to wait: no scroll stop.
    expect(options.every((o) => o.scrollUntil === undefined)).toBe(true);
    // render: late: each read's scroll stops when the page shows dated listings, as the extraction would judge them.
    options.length = 0;
    expect((await captureTgifSource({ ...deps(never, nav), read: recording, fresh: true }, { ...source, render: "late" }, WEEKEND)).state).toBe("ok");
    expect(options.map((o) => o.url)).toEqual([source.url, "https://venue.test/calendar"]);
    expect(options.every((o) => o.scrollUntil === datedListingsShownExpression())).toBe(true);
  });

  it("goes from the home page by the model's link numbers, at most two hops, when neither holds listings", async () => {
    site.set(source.url, page(source.url, "We moved our calendar."));
    site.set("https://venue.test/", page("https://venue.test/", "Welcome", ["https://venue.test/about", "https://venue.test/visit"]));
    site.set("https://venue.test/visit", page("https://venue.test/visit", "Plan your visit", ["https://venue.test/hours", "https://venue.test/events-calendar"]));
    site.set("https://venue.test/events-calendar", page("https://venue.test/events-calendar", DATED, ["https://venue.test/e/1", "https://venue.test/e/2", "https://venue.test/e/3"]));
    const asked: string[] = [];
    const choose: HopChooser = async ({ page, question }) => {
      asked.push(`${page.finalUrl}:${question}`);
      return page.finalUrl === "https://venue.test/" ? 2 : 2;
    };
    const nav = new MemoryNav();
    const out = await captureTgifSource(deps(choose, nav), source, WEEKEND);
    expect(out.state).toBe("ok");
    expect(reads).toEqual([source.url, "https://venue.test/", "https://venue.test/visit", "https://venue.test/events-calendar"]);
    expect(asked).toEqual(["https://venue.test/:events", "https://venue.test/visit:events"]);
    expect(nav.get("venue")?.url).toBe("https://venue.test/events-calendar");
    expect((files.readCapture(WEEKEND.fri, "venue") as PageCapture).hops).toEqual(reads);
    // Only the seed's words are kept when it loses; the home page and the hops that lost too keep none.
    const tries = (files.readCapture(WEEKEND.fri, "venue") as PageCapture).tries!;
    expect(tries.map((t) => "text" in t)).toEqual([true, false, false, false]);
  });

  it("stops after two hops, writes the best page it reached as not dated, and remembers nothing", async () => {
    site.set(source.url, page(source.url, "Nothing here, Fri"));
    site.set("https://venue.test/", page("https://venue.test/", "Welcome", ["https://venue.test/a"]));
    site.set("https://venue.test/a", page("https://venue.test/a", "A", ["https://venue.test/b"]));
    site.set("https://venue.test/b", page("https://venue.test/b", "B", ["https://venue.test/c"]));
    site.set("https://venue.test/c", page("https://venue.test/c", DATED, ["https://venue.test/e/1", "https://venue.test/e/2", "https://venue.test/e/3"]));
    const nav = new MemoryNav();
    const out = await captureTgifSource(deps(async () => 1, nav), source, WEEKEND);
    expect(out.state).toBe("failed");
    expect(out.reason).toMatch(/no page reached held dated listings/);
    expect(reads).not.toContain("https://venue.test/c");
    expect((files.readCapture(WEEKEND.fri, "venue") as PageCapture).dated).toBe(false);
    expect(nav.get("venue")).toBeNull();
  });

  it("never follows a number the page did not show, or a page already read", async () => {
    site.set(source.url, page(source.url, "Nothing"));
    site.set("https://venue.test/", page("https://venue.test/", "Welcome", [source.url]));
    const out = await captureTgifSource(deps(async ({ page }) => (page.finalUrl === "https://venue.test/" ? 99 : 1)), source, WEEKEND);
    expect(out.state).toBe("failed");
    expect(reads).toEqual([source.url, "https://venue.test/"]);
    reads = [];
    // The only link leads back to the seed, which was read.
    await captureTgifSource(deps(async () => 1), source, WEEKEND);
    expect(reads).toEqual([source.url, "https://venue.test/"]);
  });

  it("goes no further than a wall on the seed", async () => {
    site.set(source.url, "walled");
    const out = await captureTgifSource(deps(never), source, WEEKEND);
    expect(out).toMatchObject({ state: "walled", reason: "a wall" });
    expect(reads).toEqual([source.url]);
  });
});

/** Plan 289b728: a run reads only what it must; this weekend's good capture of a source, under 12 hours old, is reused. */
describe("a capture reused by its age", () => {
  const source: BmoretgifSource = { id: "venue", label: "The Venue", profile: "anon", url: "https://venue.test/events", kind: "page" };
  const kept = (hoursAgo: number, dated = true) =>
    files.writeCapture(WEEKEND.fri, {
      source: "venue", kind: "page", url: source.url, hops: [source.url], finalUrl: source.url, title: "Events", capturedAt: new Date(Date.parse("2026-10-23T08:00:00Z") - hoursAgo * 3_600_000).toISOString(),
      text: DATED, links: [], images: [], bytes: 10, truncated: false, signature: { links: 0, images: 0, dated: 3 }, dated,
    });
  const at = () => new Date("2026-10-23T08:00:00Z");

  it("takes a good capture under twelve hours old as it was, reading nothing", async () => {
    kept(11.9);
    const out = await captureTgifSource({ ...deps(async () => null), now: at }, source, WEEKEND);
    expect(out).toMatchObject({ state: "ok", reused: true, capture: { capturedAt: "2026-10-22T20:06:00.000Z" } });
    expect(reads).toEqual([]);
  });

  it("reads again a capture twelve hours old, one not dated, or any when every read is forced", async () => {
    site.set(source.url, page(source.url, DATED, ["https://venue.test/e/1", "https://venue.test/e/2", "https://venue.test/e/3"]));
    for (const [hours, dated, fresh] of [[12, true, false], [1, false, false], [1, true, true]] as const) {
      kept(hours, dated);
      reads = [];
      const out = await captureTgifSource({ ...deps(async () => null), now: at, fresh }, source, WEEKEND);
      expect(out.reused).toBeUndefined();
      expect(reads).toContain(source.url);
    }
  });
});

describe("the calendar locator, for this weekend's article", () => {
  const source: BmoretgifSource = { id: "beat", label: "Baltimore Beat", profile: "anon", url: "https://beat.test/arts-and-culture/", kind: "article-list" };

  it("asks which of the section's links is this weekend's article, reads it, and remembers the section", async () => {
    site.set(source.url, page(source.url, "Arts and culture", ["https://beat.test/review-of-a-play/", "https://beat.test/baltimore-arts-and-culture-events-oct-23-25/"]));
    site.set("https://beat.test/baltimore-arts-and-culture-events-oct-23-25/", page("https://beat.test/baltimore-arts-and-culture-events-oct-23-25/", DATED, ["https://a.test/1", "https://b.test/2", "https://c.test/3"]));
    const questions: string[] = [];
    const nav = new MemoryNav();
    const out = await captureTgifSource(deps(async ({ question }) => (questions.push(question), 2), nav), source, WEEKEND);
    expect(out.state).toBe("ok");
    expect(questions).toEqual(["article"]);
    expect(nav.get("beat")?.url).toBe(source.url);
    expect((files.readCapture(WEEKEND.fri, "beat") as PageCapture).hops).toEqual([source.url, "https://beat.test/baltimore-arts-and-culture-events-oct-23-25/"]);
  });

  it("reads the seed's section first, and the remembered section when the seed names no article (the manager's ruling on run 45)", async () => {
    const article = "https://beat.test/baltimore-arts-and-culture-events-oct-23-25/";
    const other = "https://beat.test/news/";
    site.set(article, page(article, DATED, ["https://a.test/1", "https://b.test/2", "https://c.test/3"]));
    site.set(other, page(other, "News", ["https://beat.test/council-vote/", article]));
    // Each section's link to this weekend's article, by its number there.
    const choose: HopChooser = async ({ page }) => (page.links.find((l) => l.url === article)?.n ?? null);
    const remembered = () => {
      const nav = new MemoryNav();
      nav.set("beat", { url: other, signature: { links: 2, images: 0, dated: 9 }, lastOk: "x" });
      return nav;
    };
    // A working seed: its section and article only, the seed remembered over the other.
    site.set(source.url, page(source.url, "Arts and culture", ["https://beat.test/review-of-a-play/", article]));
    let nav = remembered();
    expect((await captureTgifSource({ ...deps(choose, nav), fresh: true }, source, WEEKEND)).state).toBe("ok");
    expect(reads).toEqual([source.url, article]);
    expect(nav.get("beat")?.url).toBe(source.url);
    // A seed that names no article this weekend: the remembered section, its article taken and it remembered.
    reads = [];
    site.set(source.url, page(source.url, "Arts and culture", ["https://beat.test/review-of-a-play/"]));
    nav = remembered();
    expect((await captureTgifSource({ ...deps(choose, nav), fresh: true }, source, WEEKEND)).state).toBe("ok");
    expect(reads).toEqual([source.url, other, article]);
    expect(nav.get("beat")?.url).toBe(other);
    // A seed that fails to read: the remembered section all the same.
    reads = [];
    site.set(source.url, "failed");
    expect((await captureTgifSource({ ...deps(choose, remembered()), fresh: true }, source, WEEKEND)).state).toBe("ok");
    expect(reads).toEqual([source.url, other, article]);
    // A walled seed stops the source: the remembered section is not read around the wall.
    reads = [];
    site.set(source.url, "walled");
    expect((await captureTgifSource({ ...deps(choose, remembered()), fresh: true }, source, WEEKEND)).state).toBe("walled");
    expect(reads).toEqual([source.url]);
  });

  /** Plan 3b62f7a: an article that is BmoreArt's Picks syndicated is credited to Picks on its capture; Picks' own never is. */
  it("credits an article bylined BmoreArt Staff to Picks, and leaves another, and Picks' own, uncredited", async () => {
    const article = "https://beat.test/baltimore-arts-and-culture-events-oct-23-25/";
    site.set(source.url, page(source.url, "Arts and culture", [article]));
    const choose: HopChooser = async () => 1;
    site.set(article, page(article, `by ⟦9⟧ BmoreArt Staff\n${DATED}`));
    await captureTgifSource({ ...deps(choose, new MemoryNav()), fresh: true }, source, WEEKEND);
    expect((files.readCapture(WEEKEND.fri, "beat") as PageCapture).creditedTo).toBe("bmoreartpicks");
    site.set(article, page(article, `by ⟦9⟧ A Staff Writer\n${DATED}`));
    await captureTgifSource({ ...deps(choose, new MemoryNav()), fresh: true }, source, WEEKEND);
    expect((files.readCapture(WEEKEND.fri, "beat") as PageCapture).creditedTo).toBeUndefined();
    const picks = { ...source, id: "bmoreartpicks" };
    site.set(article, page(article, `by ⟦9⟧ BmoreArt Staff\n${DATED}`));
    await captureTgifSource({ ...deps(choose, new MemoryNav()), fresh: true }, picks, WEEKEND);
    expect((files.readCapture(WEEKEND.fri, "bmoreartpicks") as PageCapture).creditedTo).toBeUndefined();
    // Only an article-list's article: a calendar page's words are its own.
    const calendar: BmoretgifSource = { ...source, id: "calendar", kind: "page" };
    site.set(source.url, page(source.url, `by ⟦9⟧ BmoreArt Staff\n${DATED}`, ["https://a.test/1", "https://b.test/2", "https://c.test/3"]));
    expect((await captureTgifSource({ ...deps(async () => null, new MemoryNav()), fresh: true }, calendar, WEEKEND)).state).toBe("ok");
    expect((files.readCapture(WEEKEND.fri, "calendar") as PageCapture).creditedTo).toBeUndefined();
  });

  /** Plan 820a2ca: assembly 10's baltimorefishbowl, read with no article for this weekend, set the run aside as degraded. */
  it("answers a section read with no article for this weekend as empty, not failed, and one it could not read as failed", async () => {
    site.set(source.url, page(source.url, "Arts and culture", ["https://beat.test/review-of-a-play/"]));
    site.set("https://beat.test/", page("https://beat.test/", "Welcome"));
    expect(await captureTgifSource(deps(async () => null), source, WEEKEND)).toMatchObject({ state: "empty", reason: "read; no article for this weekend", capture: null });
    site.set(source.url, "failed");
    expect((await captureTgifSource(deps(async () => null), source, WEEKEND)).state).toBe("failed");
  });
});

/** Plan 3b62f7a, on run 52's Fishbowl capture (the Picks column, syndicated) and an earlier weekend's own article. */
describe.skipIf(absent("test/fixtures/bmoretgif/fishbowl-weekend-own-2026-10-30.json") || absent("test/fixtures/bmoretgif/fishbowl-picks-syndicated-run-52.json"))("BmoreArt's Picks, syndicated", () => {
  const captured = (name: string) => JSON.parse(held(`test/fixtures/bmoretgif/${name}.json`, '{"text":"","links":[]}')) as TgifExtracted & { capture: string };
  const picks = captured("fishbowl-picks-syndicated-run-52");
  const own = captured("fishbowl-weekend-own-2026-10-30");

  it("is told by its byline, or by its link to a bmoreart.com article", () => {
    expect(picks.capture).toMatch(/^bmoretgif\/2026-11-06\/baltimorefishbowl\/capture\.json/);
    expect(syndicatedPicks(picks)).toBe(true);
    expect(syndicatedPicks(own)).toBe(false);
    // Each alone.
    const original = "https://bmoreart.com/2026/11/bmorearts-picks-november-3-9-2.html";
    expect(picks.links.map((l) => l.url)).toContain(original);
    expect(syndicatedPicks({ ...picks, links: picks.links.filter((l) => l.url !== original) })).toBe(true);
    expect(syndicatedPicks({ ...picks, text: picks.text.replace("BmoreArt Staff", "Marcus Dieterle") })).toBe(true);
    expect(syndicatedPicks({ ...picks, text: picks.text.replace("BmoreArt Staff", "Marcus Dieterle"), links: picks.links.filter((l) => l.url !== original) })).toBe(false);
  });

  it("is never a calendar link, a bmoreart.com page itself, or a staff byline of another name", () => {
    // Run 52's copy keeps its calendar links: those alone are not the column.
    const calendar = picks.links.filter((l) => /bmoreart\.com\/events/.test(l.url));
    expect(calendar.length).toBeGreaterThan(1);
    expect(syndicatedPicks({ ...own, links: [...own.links, ...calendar] })).toBe(false);
    for (const url of ["https://bmoreart.com/2026/11/picks", "https://bmoreart.com/2026/picks.html", "https://notbmoreart.com/2026/11/picks.html", "https://bmoreart.com/events/2026/11/picks.html", "https://bmoreart.com/2026/11/issue/picks.html", "https://bmoreart.com/2026/11/picks.htmlx"]) {
      expect(syndicatedPicks({ ...own, links: [{ n: 99, url, text: "x" }] }), url).toBe(false);
    }
    expect(syndicatedPicks({ ...own, links: [{ n: 99, url: "https://www.bmoreart.com/2026/11/picks.html?ref=x", text: "x" }] })).toBe(true);
    expect(syndicatedPicks({ ...picks, finalUrl: "https://bmoreart.com/2026/11/bmorearts-picks-november-3-9-2.html" })).toBe(false);
    expect(syndicatedPicks({ ...own, text: "by ⟦4⟧ BmoreArt Staffing Agency" })).toBe(false);
    expect(syndicatedPicks({ ...own, text: "Ask BmoreArt Staff for details" })).toBe(false);
  });
});

describe("the ICS read itself", () => {
  it("asks for that one address, with onebrowser's User-Agent and no cookies, and refuses what is not a calendar", async () => {
    const { fetchCalendar } = await import("../src/bmoretgif/ics.ts");
    const seen: { url: string; init: RequestInit }[] = [];
    const answer = (body: string, status = 200) =>
      (async (url: string, init: RequestInit) => (seen.push({ url, init }), new Response(body, { status }))) as unknown as typeof fetch;
    expect(await fetchCalendar("cal@example.test", answer("BEGIN:VCALENDAR\r\nEND:VCALENDAR"))).toContain("BEGIN:VCALENDAR");
    expect(seen[0]!.url).toBe("https://calendar.google.com/calendar/ical/cal%40example.test/public/basic.ics");
    expect((seen[0]!.init.headers as Record<string, string>)["user-agent"]).toMatch(/^onebrowser\//);
    expect(seen[0]!.init.credentials).toBe("omit");
    expect(seen[0]!.init.redirect).toBe("error");
    await expect(fetchCalendar("cal@example.test", answer("<html>sign in</html>"))).rejects.toThrow(/not an ICS calendar/);
    await expect(fetchCalendar("cal@example.test", answer("", 404))).rejects.toThrow(/HTTP 404/);
  });
});

describe("the other kinds", () => {
  it("reads a gcal source's ICS by the id in its embed URL", async () => {
    const source: BmoretgifSource = { id: "indivisible", label: "Indivisible", profile: "anon", url: "https://calendar.google.com/calendar/embed?src=cal%40example.test", kind: "gcal" };
    const asked: string[] = [];
    const ics = ["BEGIN:VCALENDAR", "BEGIN:VEVENT", "UID:x", "SUMMARY:Rally", "DTSTART;TZID=America/New_York:20261024T100000", "END:VEVENT", "END:VCALENDAR"].join("\r\n");
    const out = await captureTgifSource({ ...deps(async () => null), fetchCalendar: async (id: string) => (asked.push(id), ics) }, source, WEEKEND);
    expect(out.state).toBe("ok");
    expect(asked).toEqual(["cal@example.test"]);
    expect(files.readCapture(WEEKEND.fri, "indivisible")).toMatchObject({ kind: "gcal", events: [{ uid: "x", title: "Rally", start: "2026-10-24T10:00" }] });
  });

  /** Plan bfe846c: the newsletter through gog, the mail's HTML as the page. */
  describe("a newsletter", () => {
    const source: BmoretgifSource = { id: "odette", label: "Odette Ramos", profile: "anon", url: "https://myemail.constantcontact.com/", kind: "newsletter" };
    const mail = (date: string, subject: string, html: string) => ({ subject, date, from: "news@cc.test", html });
    const HTML = `<html><head><style>p{}</style></head><body>
      <span style="display:none;max-height:0">Preheader you never see</span>
      <table><tr><td><img src="https://files.cc.test/banner.png" width="600" height="200" alt="Banner"></td></tr>
      <tr><td><p>Saturday, October 24 at 10 a.m.: Fall clean-up at Clifton Park &amp; tree planting. <a href="https://r20.rs6.test/tn.jsp?f=abc">Sign up here</a></p>
      <p>Sunday, October 25, 2 p.m. &ndash; Ward meeting at the library. <a href="https://r20.rs6.test/tn.jsp?f=def"><img src="https://files.cc.test/flyer.jpg" alt="Ward meeting flyer"></a></p>
      <p><a href="mailto:office@council.test">Write to us</a> <img src="https://files.cc.test/pixel.gif" width="1" height="1"></p></td></tr></table></body></html>`;

    it("is skipped until the reader is wired, or while gog is not configured, and failed when Gmail fails", async () => {
      expect(await captureTgifSource(deps(async () => null), source, WEEKEND)).toMatchObject({ state: "skipped", reason: expect.stringMatching(/not wired/) });
      const notConfigured = Object.assign(new Error("there is no google block (account, gog_bin) in the bmoretgif config"), { kind: "not_configured" });
      expect(await captureTgifSource({ ...deps(async () => null), newsletters: async () => Promise.reject(notConfigured) }, source, WEEKEND)).toMatchObject({ state: "skipped", reason: "there is no google block (account, gog_bin) in the bmoretgif config" });
      const refused = Object.assign(new Error("Gmail answered 500: backend"), { kind: "refused" });
      expect(await captureTgifSource({ ...deps(async () => null), newsletters: async () => Promise.reject(refused) }, source, WEEKEND)).toMatchObject({ state: "failed", reason: "the newsletter could not be read: Gmail answered 500: backend" });
    });

    it("reads the newest mail of the last fourteen days as the page, its links and pictures numbered", async () => {
      const asked: [string, number][] = [];
      const reader = async (id: string, days: number) => {
        asked.push([id, days]);
        // Not in order: the newest is taken, not the first.
        return [mail("2026-10-02T12:00:00.000Z", "Too old", "<p>old</p>"), mail("2026-10-14T12:00:00.000Z", "Last week", "<p>last</p>"), mail("2026-10-21T12:00:00.000Z", "This week in the 14th", HTML)];
      };
      const outcome = await captureTgifSource({ ...deps(async () => null), newsletters: reader }, source, WEEKEND);
      expect(asked).toEqual([["odette", 14]]);
      expect(outcome).toMatchObject({ state: "ok", reason: null, woke: false });
      const capture = files.readCapture(WEEKEND.fri, "odette") as PageCapture;
      expect(capture).toMatchObject({ kind: "newsletter", title: "This week in the 14th", url: source.url, finalUrl: source.url, hops: [] });
      expect(capture.links.map((l) => [l.n, l.url, l.text])).toEqual([
        [1, "https://r20.rs6.test/tn.jsp?f=abc", "Sign up here"],
        [2, "https://r20.rs6.test/tn.jsp?f=def", "Ward meeting flyer"],
      ]);
      expect(capture.images.map((i) => [i.n, i.src])).toEqual([
        [1, "https://files.cc.test/banner.png"],
        [2, "https://files.cc.test/flyer.jpg"],
      ]);
      expect(capture.text).toContain("Fall clean-up at Clifton Park & tree planting. ⟦1⟧ Sign up here");
      expect(capture.text).toContain("Sunday, October 25, 2 p.m. – Ward meeting at the library. ⟦2⟧ ⟦img 2⟧");
      expect(capture.text).not.toMatch(/Preheader|p\{\}|Write to us ⟦/);
      expect(capture.dated).toBe(false);
    });

    /** 1da27e5 (a) and the owner's opt-in, b2da4d8: Constant Contact's trackers, resolved before any rule sees them. */
    it("unwraps its tracker links to their destinations before numbering them, and drops one that leads nowhere", async () => {
      const tracked = HTML.replace("https://r20.rs6.test/tn.jsp?f=abc", "https://zwvwbh7ab.cc.rs6.net/tn.jsp?f=001abc").replace("https://r20.rs6.test/tn.jsp?f=def", "https://zwvwbh7ab.cc.rs6.net/tn.jsp?f=001def");
      const located: string[] = [];
      const locate = async (url: string) => (located.push(url), url.endsWith("abc") ? "https://www.cliftonpark.test/clean-up" : null);
      await captureTgifSource({ ...deps(async () => null), newsletters: async () => [mail("2026-10-21T12:00:00.000Z", "This week", tracked)], locate }, source, WEEKEND);
      const capture = files.readCapture(WEEKEND.fri, "odette") as PageCapture;
      expect(located).toEqual(["https://zwvwbh7ab.cc.rs6.net/tn.jsp?f=001abc", "https://zwvwbh7ab.cc.rs6.net/tn.jsp?f=001def"]);
      expect(capture.links.map((l) => [l.n, l.url])).toEqual([[1, "https://www.cliftonpark.test/clean-up"]]);
      // The dropped one's words stay; its mark does not.
      expect(capture.text).toContain("Ward meeting at the library. ⟦img 2⟧");
      expect(capture.text).not.toContain("⟦2⟧");
      expect(capture.trackers).toEqual({ resolved: 1, failed: 1 });
    });


    it("is skipped when its sender sent nothing in the last fourteen days", async () => {
      const outcome = await captureTgifSource({ ...deps(async () => null), newsletters: async () => [mail("2026-10-01T12:00:00.000Z", "Old", "<p>old</p>")] }, source, WEEKEND);
      expect(outcome).toMatchObject({ state: "skipped", reason: "no newsletter from its sender in the last 14 days" });
    });
  });

  describe("a tracker link", () => {
    it("is a known redirector's, and carries its destination in its parameters only sometimes", () => {
      expect(isTracker("https://zwvwbh7ab.cc.rs6.net/tn.jsp?f=001abc")).toBe(true);
      expect(isTracker("https://bmore.us1.list-manage.com/track/click?u=1&id=2")).toBe(true);
      expect(isTracker("https://www.google.com/url?q=https://venue.test/e")).toBe(true);
      expect(isTracker("https://www.google.com/search?q=x")).toBe(false);
      expect(isTracker("https://venue.test/e?url=https://other.test/")).toBe(false);
      expect(unwrapped("https://nam12.safelinks.protection.outlook.com/?url=https%3A%2F%2Fvenue.test%2Fe&data=x")).toBe("https://venue.test/e");
      expect(unwrapped("https://www.google.com/url?q=https://venue.test/e&sa=D")).toBe("https://venue.test/e");
      expect(unwrapped("https://zwvwbh7ab.cc.rs6.net/tn.jsp?f=001abc")).toBeNull();
      // A destination that is itself a tracker is no destination.
      expect(unwrapped("https://www.google.com/url?q=https%3A%2F%2Fx.cc.rs6.net%2Ftn.jsp%3Ff%3D1")).toBeNull();
    });

    it("is unwrapped by its parameters without a request, else located; one that leads to another tracker is dropped", async () => {
      const page: TgifExtracted = {
        title: "x",
        finalUrl: "x",
        text: "A ⟦1⟧ B ⟦2⟧ C ⟦3⟧ D ⟦4⟧",
        links: [
          { n: 1, url: "https://venue.test/plain", text: "a" },
          { n: 2, url: "https://www.google.com/url?q=https://venue.test/b", text: "b" },
          { n: 3, url: "https://x.cc.rs6.net/tn.jsp?f=c", text: "c" },
          { n: 4, url: "https://x.cc.rs6.net/tn.jsp?f=d", text: "d" },
        ],
        images: [],
      };
      const located: string[] = [];
      const out = await resolveTrackers(page, async (url) => (located.push(url), url.endsWith("f=c") ? "https://venue.test/c" : "https://bmore.us1.list-manage.com/track/click?u=1"));
      expect(located).toEqual(["https://x.cc.rs6.net/tn.jsp?f=c", "https://x.cc.rs6.net/tn.jsp?f=d"]);
      expect(out.page.links.map((l) => l.url)).toEqual(["https://venue.test/plain", "https://venue.test/b", "https://venue.test/c"]);
      expect(out.page.text).toBe("A ⟦1⟧ B ⟦2⟧ C ⟦3⟧ D");
      expect([out.resolved, out.failed]).toEqual([2, 1]);
      // A tracker the opt-in does not name is never asked where it leads: unwrapped by its parameters, or dropped.
      located.length = 0;
      const outside = await resolveTrackers({ ...page, text: "E ⟦5⟧", links: [{ n: 5, url: "https://urldefense.com/v3/__https://venue.test/e__;!!x", text: "e" }] }, async (url) => (located.push(url), "https://venue.test/e"));
      expect(located).toEqual([]);
      expect(out.page.links.length + outside.page.links.length).toBe(3);
      expect(outside.failed).toBe(1);
    });

    it("is located by its Location header alone, at most three hops, never reading a body, with no cookies", async () => {
      const asked: { url: string; init: RequestInit }[] = [];
      let cancelled = 0;
      const hops: Record<string, [number, string | null]> = {
        "https://x.cc.rs6.net/tn.jsp?f=a": [302, "https://y.cc.rs6.net/tn.jsp?f=b"],
        "https://y.cc.rs6.net/tn.jsp?f=b": [301, "/landing"],
        "https://y.cc.rs6.net/landing": [302, "https://venue.test/event"],
        "https://x.cc.rs6.net/tn.jsp?f=loop": [302, "https://x.cc.rs6.net/tn.jsp?f=loop"],
        "https://x.cc.rs6.net/tn.jsp?f=gone": [404, null],
      };
      const fake = (async (url: string, init: RequestInit) => {
        asked.push({ url, init });
        const [status, location] = hops[url] ?? [500, null];
        return { status, headers: new Headers(location ? { location } : {}), body: { cancel: async () => void cancelled++ }, text: async () => { throw new Error("a body was read"); } };
      }) as unknown as typeof fetch;
      // Its own path on the tracker's host is still the tracker's, so a third hop is needed.
      expect(await trackerDestination("https://x.cc.rs6.net/tn.jsp?f=a", fake)).toBe("https://venue.test/event");
      expect(asked.map((a) => a.url)).toEqual(["https://x.cc.rs6.net/tn.jsp?f=a", "https://y.cc.rs6.net/tn.jsp?f=b", "https://y.cc.rs6.net/landing"]);
      expect(asked.every((a) => a.init.redirect === "manual" && a.init.credentials === "omit" && /onebrowser/i.test(String((a.init.headers as Record<string, string>)["user-agent"])))).toBe(true);
      expect(cancelled).toBe(3);
      asked.length = 0;
      expect(await trackerDestination("https://x.cc.rs6.net/tn.jsp?f=loop", fake)).toBeNull();
      expect(asked).toHaveLength(3);
      expect(await trackerDestination("https://x.cc.rs6.net/tn.jsp?f=gone", fake)).toBeNull();
    });
  });
});

/** The two feeds diagnosed on 23 October: Waterfront's Proxi calendar (an ICS) and Balt Show Place's tumblr (an RSS of monthly posts). */
describe("a feed source", () => {
  it("reads a public ICS by its address as a calendar, no browser", async () => {
    const source: BmoretgifSource = { id: "waterfront", label: "Waterfront Partnership", profile: "anon", url: "https://app.proxi.test/api/public/events/abc/feed.ics", kind: "ics" };
    const asked: string[] = [];
    const ics = ["BEGIN:VCALENDAR", "BEGIN:VEVENT", "UID:a", "DTSTART:20261024T230000Z", "SUMMARY:Halloween", "LOCATION:Maryland Science Center", "URL:https://www.mdsci.test/events/halloween/", "END:VEVENT", "END:VCALENDAR"].join("\r\n");
    const outcome = await captureTgifSource({ ...deps(async () => null), fetchIcs: async (url: string) => (asked.push(url), ics) }, source, WEEKEND);
    expect(asked).toEqual([source.url]);
    expect(reads).toEqual([]);
    expect(outcome).toMatchObject({ state: "ok", reason: null });
    expect(files.readCapture(WEEKEND.fri, "waterfront")).toMatchObject({ kind: "ics", events: [{ title: "Halloween", start: "2026-10-24T19:00", url: "https://www.mdsci.test/events/halloween/" }] });
    // Read again (the first capture is under twelve hours old: plan 289b728).
    expect(await captureTgifSource({ ...deps(async () => null), fresh: true, fetchIcs: async () => Promise.reject(new Error("the calendar answered HTTP 404")) }, source, WEEKEND)).toMatchObject({ state: "failed", reason: "the calendar could not be read: the calendar answered HTTP 404" });
  });

  it("reads the weekend's day sections of the month's post, numbering its pictures, no browser", async () => {
    const source: BmoretgifSource = { id: "showplace", label: "Balt Show Place", profile: "anon", url: "https://showplace.test/rss", kind: "rss" };
    const post = (title: string, date: string, html: string) => `<item><title>${title}</title><link>https://showplace.test/post/${title.replace(/ /g, "-")}</link><pubDate>${date}</pubDate><description>${html.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}</description></item>`;
    const october = [
      "<h2>Thursday, October 22, 2026</h2><p>Early Band. 8PM, $10 @ Ottobar</p>",
      "<h2>Friday, October 23, 2026</h2><p>Yhwh Nailgun. 8PM, $28 @ Ottobar</p><img src=\"https://media.test/flyer-a.jpg\">",
      "<h2>Saturday, October 24, 2026</h2><p>Kut Klose. 6PM &amp; 9PM, $55 @ Keystone Korner</p>",
      "<h2>Sunday, October 25, 2026</h2><p>Earl Sweatshirt. 7PM, $SOLD OUT @ Nevermore Hall</p><img src=\"https://media.test/flyer-b.jpg\">",
      "<h2>Monday, October 26, 2026</h2><p>Monday Band. 8PM @ Metro</p>",
    ].join("");
    const feed = `<?xml version="1.0"?><rss><channel><title>Show Place</title>${post("SEPTEMBER 2026", "Sun, 30 Aug 2026 13:24:30 -0400", "<h2>Friday, September 4, 2026</h2><p>Old</p>")}${post("OCTOBER 2026 early", "Sun, 13 Sep 2026 10:00:00 -0400", "<h2>Friday, October 23, 2026</h2><p>Stale Band</p>")}${post("OCTOBER 2026", "Sun, 27 Sep 2026 22:44:38 -0400", october)}</channel></rss>`;
    const asked: string[] = [];
    const outcome = await captureTgifSource({ ...deps(async () => null), fetchFeed: async (url: string) => (asked.push(url), feed) }, source, WEEKEND);
    expect(asked).toEqual([source.url]);
    expect(reads).toEqual([]);
    expect(outcome).toMatchObject({ state: "ok", reason: null });
    const capture = files.readCapture(WEEKEND.fri, "showplace") as PageCapture;
    expect(capture).toMatchObject({ kind: "rss", title: "OCTOBER 2026", finalUrl: "https://showplace.test/post/OCTOBER-2026", hops: ["https://showplace.test/post/OCTOBER-2026"] });
    expect(capture.text).toMatch(/^Friday, October 23, 2026\n+Yhwh Nailgun\. 8PM, \$28 @ Ottobar/);
    expect(capture.text).toContain("Kut Klose. 6PM & 9PM, $55 @ Keystone Korner");
    expect(capture.text).toContain("Earl Sweatshirt. 7PM, $SOLD OUT @ Nevermore Hall");
    // The newest post for the month, not the first the feed lists.
    expect(capture.text).not.toMatch(/Early Band|Monday Band|Stale Band/);
    expect(capture.images.map((i) => [i.n, i.src])).toEqual([
      [1, "https://media.test/flyer-a.jpg"],
      [2, "https://media.test/flyer-b.jpg"],
    ]);
    // No post for the weekend's month: read, and empty (plan 96f5074), with what was looked for.
    const septemberOnly = `<rss><channel>${post("SEPTEMBER 2026", "Sun, 30 Aug 2026 13:24:30 -0400", "<p>Old</p>")}</channel></rss>`;
    expect(await captureTgifSource({ ...deps(async () => null), fresh: true, fetchFeed: async () => septemberOnly }, source, WEEKEND)).toMatchObject({ state: "empty", reason: "read; no post of the feed gives a day of this weekend (looked for OCTOBER 2026)" });
  });

  it("takes both months' posts for a weekend across two, numbered as one page", async () => {
    const source: BmoretgifSource = { id: "showplace", label: "Balt Show Place", profile: "anon", url: "https://showplace.test/rss", kind: "rss" };
    const span = { fri: "2026-10-30", sat: "2026-10-31", sun: "2026-11-01" };
    const item = (title: string, html: string) => `<item><title>${title}</title><link>https://showplace.test/${title}</link><pubDate>Sun, 27 Sep 2026 22:44:38 -0400</pubDate><description><![CDATA[${html}]]></description></item>`;
    const feed = `<rss><channel>${item("NOVEMBER 2026", '<h2>Sunday, November 1, 2026</h2><p>November show</p><img src="https://media.test/n.jpg"><h2>Monday, November 2, 2026</h2>')}${item("OCTOBER 2026", '<h2>Friday, October 30, 2026</h2><p>October show</p><img src="https://media.test/o.jpg"><h2>Saturday, October 31, 2026</h2><p>Halloween show</p>')}</channel></rss>`;
    await captureTgifSource({ ...deps(async () => null), fetchFeed: async () => feed }, source, span);
    const capture = files.readCapture(span.fri, "showplace") as PageCapture;
    expect(capture.text).toMatch(/October show[\s\S]*Halloween show[\s\S]*November show/);
    expect(capture.images.map((i) => [i.n, i.src])).toEqual([
      [1, "https://media.test/o.jpg"],
      [2, "https://media.test/n.jpg"],
    ]);
    expect(capture.text).toContain("⟦img 2⟧");
  });
});

describe("the hop prompt", () => {
  it("shows the links by number, host and path, and names the weekend", () => {
    const prompt = hopPrompt({
      source: { id: "v", label: "The Venue", profile: "anon", url: "https://venue.test/", kind: "page" },
      weekend: WEEKEND,
      page: page("https://venue.test/", "Welcome", ["https://venue.test/events?utm=x"]),
      question: "events",
    });
    expect(prompt.user).toContain("1. link 1 — venue.test/events");
    expect(prompt.user).not.toContain("utm=x");
    expect(prompt.user).toContain("Friday 2026-10-23 to Sunday 2026-10-25");
    expect(prompt.system).toMatch(/Use only a number from the list/);
  });
});

/** The manager's ruling on run 38's Peace Vigil: a calendar's repeat rides each occurrence, a moved one said so. */
describe("a calendar's repeat", () => {
  const WEEKEND_38 = { fri: "2026-10-30", sat: "2026-10-31", sun: "2026-11-01" };
  const ICS = readFileSync("test/fixtures/bmoretgif/indivisible-run-38.ics", "utf8");

  it("says each occurrence's repeat from its RRULE, and an occurrence moved with its own words an exception", () => {
    const events = calendarEventsIn(ICS, WEEKEND_38, "America/New_York");
    expect(events.map((e) => [e.title, e.start, e.recurs ?? null, e.exception ?? false])).toEqual([
      ["Kuvenudek to Voters", "2026-10-31T10:00", "monthly-by-weekday", false],
      // Friday's vigil moved to Saturday with its own words: the series' repeat, and an exception.
      ["Peace Vigil: a remembrance for All Souls", "2026-10-31T17:00", "weekly", true],
      ["Annual Lantern Walk", "2026-11-01T14:00", "yearly", false],
      ["Vigil for Victims of ICE", "2026-11-01T18:00", null, false],
    ]);
    // Unmoved, the weekly vigil is Friday's, weekly.
    const unmoved = calendarEventsIn(ICS.replace(/BEGIN:VEVENT\r\nDTSTART;TZID=America\/New_York:20261031T170000[\s\S]*?END:VEVENT\r\n/, ""), WEEKEND_38, "America/New_York");
    expect(unmoved.find((e) => e.title === "Peace Vigil")).toMatchObject({ start: "2026-10-30T17:30", recurs: "weekly" });
    expect(unmoved.find((e) => e.title === "Peace Vigil")!.exception).toBeUndefined();
  });

  it("finds a yearly row on its date in any year, or on its month's nth weekday, within its interval, count and end", () => {
    const yearly = (start: string, rule: string) =>
      calendarEventsIn(["BEGIN:VCALENDAR", "BEGIN:VEVENT", "UID:y@fixture.test", "SUMMARY:Yearly", `DTSTART;TZID=America/New_York:${start}`, `RRULE:${rule}`, "END:VEVENT", "END:VCALENDAR"].join("\r\n"), WEEKEND_38, "America/New_York").map((e) => [e.start, e.recurs]);
    expect(yearly("20231101T140000", "FREQ=YEARLY")).toEqual([["2026-11-01T14:00", "yearly"]]);
    // October's last Saturday, begun in 2020: this year's is 31 October.
    expect(yearly("20201031T190000", "FREQ=YEARLY;BYMONTH=10;BYDAY=-1SA")).toEqual([["2026-10-31T19:00", "yearly"]]);
    expect(yearly("20230601T120000", "FREQ=YEARLY;BYMONTH=10;BYMONTHDAY=30")).toEqual([["2026-10-30T12:00", "yearly"]]);
    // Every other year from 2023, two times only, or ended last year: not this weekend.
    expect(yearly("20231101T140000", "FREQ=YEARLY;INTERVAL=2")).toEqual([]);
    expect(yearly("20231101T140000", "FREQ=YEARLY;COUNT=2")).toEqual([]);
    expect(yearly("20231101T140000", "FREQ=YEARLY;UNTIL=20251231T000000Z")).toEqual([]);
  });

  it("names an RRULE's kind", () => {
    expect(["FREQ=DAILY;INTERVAL=2", "FREQ=WEEKLY;INTERVAL=2;BYDAY=TU", "FREQ=MONTHLY;BYMONTHDAY=15", "FREQ=MONTHLY;BYDAY=1TH", "FREQ=YEARLY", "FREQ=HOURLY", null].map(recurrenceOf)).toEqual(["daily", "weekly", "monthly", "monthly-by-weekday", "yearly", null, null]);
  });
});
