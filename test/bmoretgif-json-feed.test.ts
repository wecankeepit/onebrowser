import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fetchJsonEvents, hostsReadElsewhere, jsonEventsIn, JSON_FEED_MAX_BYTES } from "../src/bmoretgif/json-feed.ts";
import { captureTgifSource } from "../src/bmoretgif/capture.ts";
import { calendarListings } from "../src/bmoretgif/listings.ts";
import { BmoretgifFiles, type CalendarCapture } from "../src/bmoretgif/files.ts";
import { bmoretgifSourceProblems, bmoretgifSourcesSchema, type BmoretgifSource } from "../src/bmoretgif/sources.ts";
import { absent, held } from "./docs-here.ts";

const WEEKEND = { fri: "2026-10-30", sat: "2026-10-31", sun: "2026-11-01" };
const TZ = "America/New_York";
const FIXTURE = JSON.parse(held("test/fixtures/bmoretgif/codecollective-events-run-47.json", '{"events":[]}')) as { events: Record<string, unknown>[] };
const event = (over: Record<string, unknown>) => ({ name: "x", startDate: "2026-10-31T23:00:00+00:00", url: "https://e.test/x", status: "ACTIVE", location: {}, source: "https://e.test/", ...over });
const MEETUP = event({ name: "Baltimore JS Meetup", startDate: "2026-10-31T22:00:00+00:00", endTime: "2026-10-31T20:00:00-04:00", url: "https://www.meetup.com/bmorejs/events/1/", source: "https://www.meetup.com/bmorejs/", location: { name: "Spark", address: "8 Market Pl", latitude: 39.2894, longitude: -76.6066 } });
const LUMA = event({ name: "AI Builders Night", startDate: "2026-11-01T22:30:00+00:00", url: "https://lu.ma/ai-builders", source: "https://lu.ma/codecollective", location: { name: "Impact Hub" } });
const OUTSIDE = event({ name: "County Fair Night", source: "https://www.harfordcountymd.gov/calendar.aspx", location: { name: "Arbutus Hall", latitude: 39.2454, longitude: -76.6997 } });
const CANCELLED = event({ name: "Called Off", status: "CANCELLED" });
const NEXT_WEEK = event({ name: "Next Week", startDate: "2026-11-07T23:00:00+00:00" });
const RUN = event({ name: "Harvest Market", startDate: "2026-10-29T14:00:00+00:00", endDate: "2026-11-01T21:00:00+00:00" });
// The block's other sources: Visit Baltimore (scrubbed "City.org" in the fixture), a calendar by its home, a newsletter.
const OTHERS: Pick<BmoretgifSource, "id" | "kind" | "url" | "home">[] = [
  { id: "visit", kind: "page", url: "https://city.org/events/" },
  { id: "allies", kind: "gcal", url: "https://calendar.google.com/calendar/embed?src=x", home: "https://alliesfordemocracy.test/" },
  { id: "odette", kind: "newsletter", url: "https://lp.constantcontactpages.test/su/x", home: "https://www.odetteramos.test/" },
  { id: "codecollective", kind: "json", url: "https://codecollective.test/city/upcoming_events.json" },
];

describe("a JSON event feed's events", () => {
  it.skipIf(absent("test/fixtures/bmoretgif/codecollective-events-run-47.json"))("are the weekend's, in local time, ACTIVE, inside the city or placeless, and not read elsewhere", () => {
    const elsewhere = hostsReadElsewhere(OTHERS as BmoretgifSource[], "codecollective");
    const { events, dropped } = jsonEventsIn([...FIXTURE.events, MEETUP, LUMA, OUTSIDE, CANCELLED, NEXT_WEEK, RUN, "junk", { name: "No date" }], WEEKEND, TZ, elsewhere);
    expect(events.map((e) => [e.title, e.start, e.end])).toEqual([
      // Its +00:00 start made the city's wall clock, its -04:00 end the same.
      ["Let's Play! One Night Ultimate Werewolf", "2026-10-30T15:30", "2026-10-30T16:30"],
      // No point: kept for the place lookup; its weekly repeat a calendar's.
      ["Columbia Community Care Weekly Food Distribution", "2026-10-31T09:00", "2026-10-31T11:00"],
      // The tech feeds, through both filters.
      ["Baltimore JS Meetup", "2026-10-31T18:00", "2026-10-31T20:00"],
      ["AI Builders Night", "2026-11-01T17:30", null],
      // Begun on Thursday, running into the weekend.
      ["Harvest Market", "2026-10-29T10:00", "2026-11-01T16:00"],
    ]);
    // The Flag House's (crawled from Visit Baltimore's host), the county's, the cancelled one.
    expect(dropped).toEqual({ outsideCity: 1, readElsewhere: 1, inactive: 1, spanEndsBeforeWeekend: 0, awayAddress: 0 });
    const columbia = events.find((e) => e.title.startsWith("Columbia"))!;
    expect(columbia).toMatchObject({ recurs: "weekly", venue: "Columbia Community Care", address: "8775 Cloudleap Ct #107, Columbia, MD", url: "https://columbiacommunitycare.org/programs-events/", allDay: false });
    expect(events[0]).toMatchObject({ venue: "Pennsylvania Avenue", url: "https://calendar.prattlibrary.org/event/lets-play-one-night-ultimate-werewolf" });
    expect(events[0]!.description).toMatch(/^One Night Ultimate Werewolf/);
  });

  /**
   * Run 50 (the manager's rulings): "IAU 17th General Conference", Murdoch University (Perth), no point, its start at
   * +00:00 on Tuesday and its end at -05:00 on the Friday 23:59, passed the cut as a run into the weekend; and an event
   * with no point but an address in another state would pass as placeless. Friday is the weekend's: a span is cut only
   * when it has no time left on any of its days.
   */
  it("cut a span ended by the weekend's first minute, and an event with no point whose address is in another state", () => {
    const NOV = { fri: "2026-11-06", sat: "2026-11-07", sun: "2026-11-08" };
    const at = (over: Record<string, unknown>) => event({ startDate: "2026-11-06T23:00:00+00:00", ...over });
    // Attendable on Friday, to 23:59: kept; with no point and only its venue's name, it goes on to the place lookup.
    const perth = at({ name: "IAU 17th General Conference", startDate: "2026-11-03T00:00:00+00:00", endTime: "2026-11-06T23:59:00-05:00", location: { name: "Murdoch University" } });
    const midnight = at({ name: "Ends at midnight", startDate: "2026-11-04T14:00:00+00:00", endTime: "2026-11-06T00:00:00-05:00" });
    const fair = at({ name: "Craft Fair", startDate: "2026-11-04T14:00:00+00:00", endTime: "2026-11-07T17:00:00-05:00", location: { name: "Hall", latitude: 39.2894, longitude: -76.6066 } });
    const dc = at({ name: "Closing Reception", location: { name: "Willow Street Gallery", address: "6925 Willow St NW, Washington, DC 20012" } });
    const md = at({ name: "Food Drive", location: { name: "Columbia Community Care", address: "8775 Cloudleap Ct #107, Columbia, MD 21045" } });
    // An address in another state beside a point: the point decides.
    const pointed = at({ name: "Pointed", location: { address: "1 Main St, Arlington, VA 22201", latitude: 39.2894, longitude: -76.6066 } });
    const { events, dropped, read } = jsonEventsIn([perth, midnight, fair, dc, md, pointed, at({ name: "Later", startDate: "2026-11-14T23:00:00+00:00" })], NOV, TZ, new Set());
    expect(events.map((e) => e.title)).toEqual(["IAU 17th General Conference", "Craft Fair", "Food Drive", "Pointed"]);
    expect(dropped).toMatchObject({ spanEndsBeforeWeekend: 1, awayAddress: 1 });
    // Seven read, six in the weekend's window (the next weekend's not), two of the four kept with no point.
    expect(read).toEqual({ feed: 7, weekend: 6, noPoint: 2 });
  });

  it("drop only what a host another source reads crawled: a page's site and home, a calendar's or newsletter's home, never its own", () => {
    expect([...hostsReadElsewhere(OTHERS as BmoretgifSource[], "codecollective")].sort()).toEqual(["alliesfordemocracy.test", "city.org", "odetteramos.test"]);
    // A source's own hosts are never the ones read elsewhere.
    expect(hostsReadElsewhere(OTHERS as BmoretgifSource[], "visit").has("city.org")).toBe(false);
    // Google's calendar host and Constant Contact's are platforms, not the curators: a feed crawled from them stays.
    const { events } = jsonEventsIn([event({ name: "Org calendar night", source: "https://calendar.google.com/calendar/ical/org/public/basic.ics" }), event({ name: "Webcal night", source: "webcal://www.city.org/?ical=1" })], WEEKEND, TZ, hostsReadElsewhere(OTHERS as BmoretgifSource[], "codecollective"));
    expect(events.map((e) => e.title)).toEqual(["Org calendar night"]);
  });

  it.skipIf(absent("test/fixtures/bmoretgif/codecollective-events-run-47.json"))("are listings as a calendar's: venue and address apart, its repeat kept", () => {
    const { events } = jsonEventsIn([...FIXTURE.events, MEETUP], WEEKEND, TZ, new Set());
    const capture: CalendarCapture = { source: "codecollective", kind: "json", url: "https://x.test/feed.json", capturedAt: "x", events };
    const listings = calendarListings(capture, WEEKEND);
    expect(listings.find((l) => l.title === "Baltimore JS Meetup")).toMatchObject({ venue: "Spark", address: "8 Market Pl", start: "2026-10-31T18:00", primaryUrls: [{ n: 0, url: "https://www.meetup.com/bmorejs/events/1/" }], occurs: "once" });
    expect(listings.find((l) => l.title.startsWith("Columbia"))).toMatchObject({ recurs: "weekly" });
  });
});

describe("a JSON event feed's read", () => {
  let dir: string;
  beforeEach(() => (dir = mkdtempSync(join(tmpdir(), "bmoretgif-json-"))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const answer = (body: string, status = 200) => (async () => new Response(body, { status })) as unknown as typeof fetch;

  it("takes a list, or the first list an object holds; refuses an error, not JSON, no list, or too large", async () => {
    expect(await fetchJsonEvents("https://x.test/f.json", answer(JSON.stringify([{ name: "a" }])))).toEqual([{ name: "a" }]);
    expect(await fetchJsonEvents("https://x.test/f.json", answer(JSON.stringify({ meta: 1, events: [{ name: "b" }] })))).toEqual([{ name: "b" }]);
    await expect(fetchJsonEvents("https://x.test/f.json", answer("", 404))).rejects.toThrow(/HTTP 404/);
    await expect(fetchJsonEvents("https://x.test/f.json", answer("<html>"))).rejects.toThrow(/not JSON/);
    await expect(fetchJsonEvents("https://x.test/f.json", answer(JSON.stringify({ meta: 1 })))).rejects.toThrow(/no list of events/);
    await expect(fetchJsonEvents("https://x.test/f.json", answer(" ".repeat(JSON_FEED_MAX_BYTES + 1)))).rejects.toThrow(/larger than/);
  });

  it.skipIf(absent("test/fixtures/bmoretgif/codecollective-events-run-47.json"))("is a source of its own kind: written as a calendar's capture with what its filters dropped, empty said, a failure failed", async () => {
    const files = new BmoretgifFiles(dir);
    const source: BmoretgifSource = { id: "codecollective", label: "Code Collective", profile: "anon", url: "https://codecollective.test/city/upcoming_events.json", kind: "json", curated: "questionable" };
    const deps = { registry: { profile: () => ({ id: "anon", enabled: true }), supervisor: () => null } as never, files, nav: { get: () => null, set: () => undefined } as never, chooseHop: (async () => null) as never, timeZone: TZ, readElsewhere: new Set(["city.org"]), fresh: true };
    const out = await captureTgifSource({ ...deps, fetchJson: async () => [...FIXTURE.events, MEETUP, OUTSIDE] }, source, WEEKEND);
    expect(out.state).toBe("ok");
    // What it read beside what it kept: the feed's five, the weekend's four, the two kept with no point.
    expect(files.readCapture(WEEKEND.fri, "codecollective")).toMatchObject({ kind: "json", url: source.url, dropped: { outsideCity: 1, readElsewhere: 1, inactive: 0, spanEndsBeforeWeekend: 0, awayAddress: 0 }, read: { feed: 5, weekend: 5, noPoint: 2 } });
    expect((files.readCapture(WEEKEND.fri, "codecollective") as CalendarCapture).events.map((e) => e.title)).toEqual(["Let's Play! One Night Ultimate Werewolf", "Columbia Community Care Weekly Food Distribution", "Baltimore JS Meetup"]);
    expect(await captureTgifSource({ ...deps, fetchJson: async () => [NEXT_WEEK] }, source, WEEKEND)).toMatchObject({ state: "ok", reason: "the feed has nothing this weekend" });
    expect(await captureTgifSource({ ...deps, fetchJson: async () => Promise.reject(new Error("the feed answered HTTP 503")) }, source, WEEKEND)).toMatchObject({ state: "failed", reason: "the feed could not be read: the feed answered HTTP 503" });
  });

  it("takes json as a kind: https and anon only", () => {
    const base = { id: "codecollective", label: "Code Collective", profile: "anon", url: "https://codecollective.test/city/upcoming_events.json", kind: "json" as const };
    expect(bmoretgifSourcesSchema.parse([base])[0]!.kind).toBe("json");
    const profiles = [{ id: "anon" }, { id: "nytimes" }];
    expect(bmoretgifSourceProblems([base], profiles)).toEqual([]);
    expect(bmoretgifSourceProblems([{ ...base, url: "http://codecollective.test/f.json" }], profiles)[0]).toMatch(/must be https/);
    expect(bmoretgifSourceProblems([{ ...base, profile: "nytimes" }], profiles)[0]).toMatch(/must be anon/);
  });
});
