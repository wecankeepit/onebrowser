/**
 * The standing seed's steps after the record is read (the manager's ruling 3eaf3eb): each row's title from its page's
 * picture, and its repeat rule in the store's shape (BmoretgifRepeat, migration 044 as amended), its dates resolved
 * against the issue's Friday. The rows are the 27 March 2026 issue's, from the cut fixture.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseStandingRecord, type RecordRow } from "../src/bmoretgif/archive.ts";
import { checkByHost, linkAlive, recordFile, seedRepeat, seedStandingRecord, titleRecordRows } from "../src/bmoretgif/record.ts";
import { Store } from "../src/store/index.ts";
import { absent, held } from "./docs-here.ts";

const FRIDAY = "2026-03-27";
const rows = parseStandingRecord(held("test/fixtures/bmoretgif/standing-record-20260327.xml"));
const row = (repeatLine: string, page = 1): RecordRow => ({ ...parseStandingRecord(`<page number="0"><text><b>standing happenings</b></text></page><page number="${page}"><text><a href="https://x.test/">x.test</a></text><text>${repeatLine}</text></page>`)[0]! });

describe("a record row's rule, as the store keeps it", () => {
  it.skipIf(absent("test/fixtures/bmoretgif/standing-record-20260327.xml"))("names its days, its week of the month and its time, and keeps its words", () => {
    expect(seedRepeat(rows.find((r) => r.page === 86)!, FRIDAY)).toEqual({ recurs: "weekly", weekdays: ["Mon", "Fri"], ordinal: null, time: "19:00", since: null, through: null, except: null, words: "weekly Mon and Fri 7p" });
    expect(seedRepeat(rows.find((r) => r.page === 138)!, FRIDAY)).toEqual({ recurs: "every-other-month", weekdays: ["Sun"], ordinal: "last", time: "12:00", since: null, through: null, except: null, words: "every other month last Sun noon" });
    expect(seedRepeat(rows.find((r) => r.page === 136)!, FRIDAY)).toMatchObject({ recurs: "irregular", weekdays: [], ordinal: null, time: null });
    // Mon to Sun, as the store orders them, whatever the line's order.
    expect(seedRepeat(row("monthly second Sat or Sun 9a"), FRIDAY)!.weekdays).toEqual(["Sat", "Sun"]);
    expect(seedRepeat(row("weekly Sun and Mon 9a"), FRIDAY)!.weekdays).toEqual(["Mon", "Sun"]);
  });

  it("resolves a last date against the issue's Friday, and takes a season for the months outside it", () => {
    // The next such date on or after it.
    expect(seedRepeat(row("weekly Thu 6:30p (through Aug 14)"), FRIDAY)!.through).toBe("2026-08-14");
    expect(seedRepeat(row("weekly Fri 6p through Mar 20"), FRIDAY)!.through).toBe("2027-03-20");
    // A month alone is its last day.
    expect(seedRepeat(row("monthly third Sat through Oct"), FRIDAY)!.through).toBe("2026-10-31");
    // A month before "through" and a day after it: a last date, not a season.
    expect(seedRepeat(row("monthly second Sat Sep through Oct 18"), FRIDAY)).toMatchObject({ through: "2026-10-18", except: null });
    // A season every year: no last date, the months outside it skipped.
    expect(seedRepeat(row("monthly various Thu 8p Sep through Apr"), FRIDAY)).toMatchObject({ through: null, except: "May,Jun,Jul,Aug" });
    expect(seedRepeat(row("monthly third Thu 7p Jan through Jun"), FRIDAY)).toMatchObject({ through: null, except: "Jul,Aug,Sep,Oct,Nov,Dec" });
    // The months its words skip.
    expect(seedRepeat(row("weekly Sun 7a (except Jan-Mar)"), FRIDAY)!.except).toBe("Jan,Feb,Mar");
    expect(seedRepeat(row("monthly second Sun (except Jan & Feb)"), FRIDAY)!.except).toBe("Jan,Feb");
    expect(seedRepeat(row("weekly Sun 7a (except Nov-Feb)"), FRIDAY)!.except).toBe("Jan,Feb,Nov,Dec");
    expect(seedRepeat({ ...row("x"), repeatLine: "x", repeat: null }, FRIDAY)).toBeNull();
  });
});

describe("a record row's title", () => {
  it.skipIf(absent("test/fixtures/bmoretgif/standing-record-20260327.xml"))("is read once from its page's picture, kept rows not asked again, a failed ask none", async () => {
    const asked: { user: string; images: number; stage?: string }[] = [];
    const rendered: number[] = [];
    const ask = async (call: { user: string; images?: unknown[]; stage?: string }) => {
      asked.push({ user: call.user, images: call.images?.length ?? 0, stage: call.stage });
      if (call.user.includes("weekly Mon 4p")) return { title: "  Charles Village   Chess Club " };
      if (call.user.includes("weekly Mon 6p")) throw new Error("timed out");
      return { title: null };
    };
    const out = await titleRecordRows(rows.slice(0, 4), "/x/20260327.pdf", { ask: ask as never, render: async (_pdf, page) => (rendered.push(page), "cG5n"), kept: new Map([[86, "Swing Night"]]) });
    expect(out.rows.map((r) => [r.page, r.title])).toEqual([[83, "Charles Village Chess Club"], [84, null], [85, null], [86, "Swing Night"]]);
    expect(rendered).toEqual([83, 84, 85]);
    expect(out).toMatchObject({ asked: 3, failed: 2 });
    expect(asked.every((a) => a.images === 1 && a.stage === "standing-title")).toBe(true);
    expect(asked[1]!.user).toContain("Its words: The 100 Heads Portrait Night");
  });
});

/** The seed written (the manager's ruling 4cb5e7e): a dry run counts, a write keeps; a second run finds its rows again. */
describe.skipIf(absent("test/fixtures/bmoretgif/standing-record-20260327.xml"))("the record seeded into the registry", () => {
  const xml = held("test/fixtures/bmoretgif/standing-record-20260327.xml");
  const PDF = "/x/archive/20260327.pdf";
  let dir: string;
  beforeEach(() => (dir = mkdtempSync(join(tmpdir(), "bmoretgif-seed-"))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const seeding = (store: Store, kept = new Map<number, string | null>()) => {
    const reads: string[] = [];
    const places: string[] = [];
    let titles = kept;
    const deps = {
      ask: (async (call: { user: string }) => ({ title: call.user.includes("weekly Mon 4p") ? "Charles Village Chess Club" : call.user.includes("Mon and Fri") ? "Swing Night" : null })) as never,
      render: async () => "cG5n",
      xml: async () => xml,
      read: async (url: string) => (reads.push(url), url.includes("100headsociety") ? { ok: false, error: { code: "upstream", message: `${url} answered 404` } } : url.includes("mobtown") ? { ok: false, error: { code: "upstream", message: `${url} answered 403` } } : { ok: true }),
      place: async (name: string) => (places.push(name), ({ address: "places:x", state: "placed", matched_address: null, lat: 39.3, lon: -76.6, geoid: name.includes("Chess") ? "24005" : "24510", matched_at: "x", source: "places", name, formatted_address: null, google_place_id: null, maps_url: null, inCity: !name.includes("Chess"), county: "coordinates" }) as never),
      store,
      titles: { read: () => titles, write: (t: Map<number, string | null>) => void (titles = t) },
      now: () => new Date("2026-11-04T12:00:00Z"),
    };
    return { deps, reads, places, titles: () => titles };
  };

  it("counts without writing on a dry run, and writes the kept rows and their rules on a write, found again the next time", async () => {
    const store = new Store(join(dir, "registry.sqlite"));
    try {
      const dry = seeding(store);
      const counts = await seedStandingRecord(PDF, { write: false }, dry.deps);
      // 8 rows; the 100 Heads link answers 404 (dead, dropped); the Chess Club is placed outside the city (dropped);
      // the meetup and facebook rows' links are platforms, never checked; mobtown's 403 says nothing (kept).
      expect(counts).toMatchObject({ rows: 8, unread: 0, titlesRead: 8, titlesFailed: 0, dead: 1, linksRehomed: 0, outside: 1, written: 0, adopted: 0 });
      expect(dry.reads.some((u) => u.includes("meetup.com") || u.includes("facebook.com"))).toBe(false);
      expect(store.bmoretgifHappeningsByHost("mobtownballroom.com")).toEqual([]);
      // Titles kept: the write asks none again.
      const write = seeding(store, dry.titles());
      const wrote = await seedStandingRecord(PDF, { write: true }, write.deps);
      expect(wrote).toMatchObject({ titlesRead: 0, written: 6, found: 0 });
      const swing = store.bmoretgifHappeningsByHost("mobtownballroom.com");
      expect(swing).toMatchObject([{ title: "Swing Night", kind: "standing", decided_by: "record", primary_url: "https://www.mobtownballroom.com/", first_seen: "2026-03-27" }]);
      expect(store.bmoretgifRepeat(swing[0]!.id)).toMatchObject({ recurs: "weekly", weekdays: ["Mon", "Fri"], time: "19:00", words: "weekly Mon and Fri 7p", link: "https://www.mobtownballroom.com/", link_alive: null, decided_by: "record" });
      // A platform's row is kept, its link unchecked; one with no title has its host and rule for its name.
      const meetup = store.bmoretgifHappeningsByHost("meetup.com");
      expect(meetup.length).toBe(2);
      expect(meetup.every((h) => store.bmoretgifRepeat(h.id)!.link_checked_at === null)).toBe(true);
      expect(meetup.map((h) => h.title).sort()).toEqual(["meetup.com, once or twice a month (various time)", "meetup.com, weekly Mon 6p"]);
      // Again: the same rows, found by their links.
      const again = await seedStandingRecord(PDF, { write: true }, seeding(store, write.titles()).deps);
      expect(again).toMatchObject({ written: 6, found: 6 });
      expect(store.bmoretgifHappeningsByHost("meetup.com")).toHaveLength(2);
    } finally {
      store.close();
    }
  });

  it("calls a link dead only when its name does not resolve or it is not found; anything else says nothing", () => {
    expect(linkAlive({ ok: true })).toBe(true);
    expect(linkAlive({ ok: false, error: { code: "upstream", message: "https://x.test/ answered 404" } })).toBe(false);
    expect(linkAlive({ ok: false, error: { code: "upstream", message: "https://x.test/ answered 410" } })).toBe(false);
    expect(linkAlive({ ok: false, error: { code: "navigation", message: "net::ERR_NAME_NOT_RESOLVED at https://x.test/" } })).toBe(false);
    expect(linkAlive({ ok: false, error: { code: "not_found", message: "404" } })).toBe(false);
    expect(linkAlive({ ok: false, error: { code: "upstream", message: "https://x.test/ answered 403" } })).toBeNull();
    expect(linkAlive({ ok: false, error: { code: "challenge", message: "a captcha" } })).toBeNull();
    expect(linkAlive(null)).toBeNull();
  });

  it("asks a gone path again at its site's root and the events page the root links, dead only when the site is", async () => {
    const GONE = { ok: false, error: { code: "upstream", message: "answered 404" } };
    const asking = (answers: Record<string, unknown>) => {
      const asked: string[] = [];
      return { asked, read: async (url: string) => (asked.push(url), url in answers ? answers[url] : { ok: false, error: { code: "upstream", message: "answered 403" } }) };
    };
    const CHESS = "https://brewery.test/event/chess-club/2025-01-20/";
    const home = (links: { url: string; text: string }[]) => ({ ok: true, extracted: { links } });
    // Read: as it is.
    expect(await checkByHost(CHESS, asking({ [CHESS]: { ok: true } }).read)).toEqual({ alive: true, link: CHESS, rehomed: false });
    // Gone, its root linking its events page, read: that page, off-host and home links passed over.
    const events = asking({ [CHESS]: GONE, "https://brewery.test/": home([{ url: "https://other.test/events", text: "Events" }, { url: "https://brewery.test/", text: "Events at the brewery" }, { url: "https://brewery.test/menu", text: "Menu" }, { url: "https://brewery.test/whats-on?utm_source=x", text: "What's On" }]), "https://brewery.test/whats-on": { ok: true }, "https://brewery.test/whats-on?utm_source=x": { ok: true } });
    expect(await checkByHost(CHESS, events.read)).toEqual({ alive: true, link: "https://brewery.test/whats-on", rehomed: true });
    expect(events.asked).toEqual([CHESS, "https://brewery.test/", "https://brewery.test/whats-on?utm_source=x"]);
    // Its events page not read, or none linked: its root.
    expect(await checkByHost(CHESS, asking({ [CHESS]: GONE, "https://brewery.test/": home([{ url: "https://brewery.test/events", text: "Events" }]), "https://brewery.test/events": GONE }).read)).toEqual({ alive: true, link: "https://brewery.test/", rehomed: true });
    expect(await checkByHost(CHESS, asking({ [CHESS]: GONE, "https://brewery.test/": { ok: true } }).read)).toEqual({ alive: true, link: "https://brewery.test/", rehomed: true });
    // Its root saying nothing (a 403): unknown, at its root.
    expect(await checkByHost(CHESS, asking({ [CHESS]: GONE }).read)).toEqual({ alive: null, link: "https://brewery.test/", rehomed: true });
    // Its root gone, or its name unresolved: dead, its link as it was.
    expect(await checkByHost(CHESS, asking({ [CHESS]: GONE, "https://brewery.test/": GONE }).read)).toEqual({ alive: false, link: CHESS, rehomed: false });
    const unresolved = { ok: false, error: { code: "navigation", message: "net::ERR_NAME_NOT_RESOLVED" } };
    expect(await checkByHost(CHESS, asking({ [CHESS]: GONE, "https://brewery.test/": unresolved }).read)).toEqual({ alive: false, link: CHESS, rehomed: false });
    const once = asking({ [CHESS]: unresolved });
    expect(await checkByHost(CHESS, once.read)).toEqual({ alive: false, link: CHESS, rehomed: false });
    expect(once.asked).toEqual([CHESS]);
    // A root that is gone is not asked twice.
    const root = asking({ "https://brewery.test/": GONE });
    expect(await checkByHost("https://brewery.test/", root.read)).toEqual({ alive: false, link: "https://brewery.test/", rehomed: false });
    expect(root.asked).toHaveLength(1);
    // A read that throws says nothing.
    expect(await checkByHost(CHESS, async () => Promise.reject(new Error("closed")))).toEqual({ alive: null, link: CHESS, rehomed: false });
  });

  it("writes a re-homed row at its live page, two rows sharing one link as two, and keeps every row read as record.json", async () => {
    const store = new Store(join(dir, "registry.sqlite"));
    try {
      const page = (n: number, href: string, line: string) => `<page number="${n}"><text><a href="${href}">${href}</a></text><text>${line}</text></page>`;
      const three =
        '<page number="1"><text><b>standing happenings</b></text></page>' +
        page(2, "https://brewery.test/event/chess-club/2025-01-20/", "weekly Mon 4p") +
        page(3, "https://house.test/", "weekly Tue 9p") +
        page(4, "https://house.test/", "weekly Wed 8p") +
        page(5, "https://gone.test/", "weekly Thu 6p") +
        page(6, "https://nowhere.test/", "most days");
      const { deps, reads } = seeding(store);
      const asked = (call: { user: string }) => ({ title: call.user.includes("Mon 4p") ? "Chess Club" : call.user.includes("Tue 9p") ? "Jam Session" : call.user.includes("Wed 8p") ? "Trivia Night" : null });
      const read = async (url: string) => (reads.push(url), url.includes("chess-club") || url.includes("gone.test") ? { ok: false, error: { code: "upstream", message: "answered 404" } } : url === "https://brewery.test/" ? { ok: true, extracted: { links: [{ n: 1, url: "https://brewery.test/events", text: "Events" }] } } : { ok: true });
      const file = join(dir, "standing", "record.json");
      const seed = { ...deps, ask: (async (call: { user: string }) => asked(call)) as never, xml: async () => three, read, place: async (name: string) => ({ ...((await deps.place(name)) as object), inCity: true }) as never, record: recordFile(file) };
      const counts = await seedStandingRecord(PDF, { write: true }, seed);
      expect(counts).toMatchObject({ rows: 5, unread: 1, linksChecked: 4, alive: 3, dead: 1, linksRehomed: 1, written: 3, found: 0 });
      const chess = store.bmoretgifHappeningsByHost("brewery.test");
      expect(chess).toMatchObject([{ title: "Chess Club", primary_url: "https://brewery.test/events" }]);
      expect(store.bmoretgifRepeat(chess[0]!.id)).toMatchObject({ link: "https://brewery.test/events", link_alive: true });
      // Two rows linking one page are two happenings, each with its rule; found again as two.
      const house = store.bmoretgifHappeningsByHost("house.test");
      expect(house.map((h) => [h.title, store.bmoretgifRepeat(h.id)!.words]).sort()).toEqual([["Jam Session", "weekly Tue 9p"], ["Trivia Night", "weekly Wed 8p"]]);
      expect(await seedStandingRecord(PDF, { write: true }, seed)).toMatchObject({ written: 3, found: 3 });
      expect(store.bmoretgifHappeningsByHost("house.test")).toHaveLength(2);
      // Every row as read, its drop with it.
      const kept = JSON.parse(readFileSync(file, "utf8"));
      expect(kept.map((r: { page: number; dropped: string | null }) => [r.page, r.dropped])).toEqual([[2, null], [3, null], [4, null], [5, "dead"], [6, "unread"]]);
      expect(kept[0]).toMatchObject({ title: "Chess Club", links: ["https://brewery.test/event/chess-club/2025-01-20/"], repeatLine: "weekly Mon 4p", link: "https://brewery.test/events", linkAlive: true, rehomed: true, place: "in-city", repeat: { recurs: "weekly", weekdays: ["Mon"], time: "16:00" } });
      expect(kept[3]).toMatchObject({ link: "https://gone.test/", linkAlive: false, rehomed: false, place: null });
    } finally {
      store.close();
    }
  });

  it("adopts another decider's row by its link or host and its title, never twinning it, and never one only like it", async () => {
    const store = new Store(join(dir, "registry.sqlite"));
    try {
      const row = (title: string, kind: "one-weekend" | "multi-weekend", decided_by: string, primary_url: string | null, last_seen = "2026-10-23") =>
        store.addBmoretgifHappening({ sponsor_host: "house.test", title, first_seen: "2025-06-06", last_seen, kind, primary_url, ticket_url: null, youtube_url: null, place_id: null, decided_by, notes: null });
      const jam = row("Jam Session", "one-weekend", "archive", "https://house.test/");
      const trivia = row("TRIVIA NIGHT", "one-weekend", "collation", "https://house.test/trivia", "2026-01-09");
      const like = row("Open Mic Night Special", "one-weekend", "archive", null);
      const page = (n: number, line: string) => `<page number="${n}"><text><a href="https://house.test/">https://house.test/</a></text><text>${line}</text></page>`;
      const two = '<page number="1"><text><b>standing happenings</b></text></page>' + page(2, "weekly Tue 9p") + page(3, "weekly Wed 8p") + page(4, "weekly Thu 7p");
      const { deps } = seeding(store);
      const seed = { ...deps, xml: async () => two, ask: (async (call: { user: string }) => ({ title: call.user.includes("Tue 9p") ? "Jam Session" : call.user.includes("Wed 8p") ? "Trivia Night" : "Open Mic Night" })) as never, place: async () => null };
      const counts = await seedStandingRecord(PDF, { write: true }, seed);
      expect(counts).toMatchObject({ written: 3, found: 0, adopted: 2 });
      // No twins: the host's rows as they were, two with the record's rule; a title only inside another's is its own row.
      const opened = store.bmoretgifHappeningsByHost("house.test").find((h) => h.title === "Open Mic Night")!;
      expect(opened).toMatchObject({ decided_by: "record", kind: "standing" });
      expect(store.bmoretgifHappeningsByHost("house.test").map((h) => h.id).sort()).toEqual([jam, trivia, like, opened.id].sort());
      // The archive's sighting becomes standing; its id, decider, first and later sightings kept.
      expect(store.bmoretgifHappening(jam)).toMatchObject({ title: "Jam Session", kind: "standing", decided_by: "archive", first_seen: "2025-06-06", last_seen: "2026-10-23", primary_url: "https://house.test/" });
      expect(store.bmoretgifRepeat(jam)).toMatchObject({ words: "weekly Tue 9p", decided_by: "record" });
      // Collation's live judgment kept, found by its host and title, and given the rule all the same.
      // Its sighting before the record's is the record's now.
      expect(store.bmoretgifHappening(trivia)).toMatchObject({ title: "TRIVIA NIGHT", kind: "one-weekend", decided_by: "collation", primary_url: "https://house.test/trivia", last_seen: "2026-03-27" });
      expect(store.bmoretgifRepeat(trivia)).toMatchObject({ words: "weekly Wed 8p", decided_by: "record" });
      expect(store.bmoretgifRepeat(like)).toBeNull();
      // Again: the same two adopted, still no twins.
      expect(await seedStandingRecord(PDF, { write: true }, seed)).toMatchObject({ written: 3, found: 1, adopted: 2 });
      expect(store.bmoretgifHappeningsByHost("house.test")).toHaveLength(4);
      // The record's own row is preferred over another decider's on the same link and title.
      const own = store.addBmoretgifHappening({ sponsor_host: "house.test", title: "Jam Session", first_seen: "2026-03-27", last_seen: "2026-03-27", kind: "standing", primary_url: null, ticket_url: null, youtube_url: null, place_id: null, decided_by: "record", notes: null });
      expect(await seedStandingRecord(PDF, { write: true }, seed)).toMatchObject({ found: 2, adopted: 1 });
      expect(store.bmoretgifRepeat(own)).toMatchObject({ words: "weekly Tue 9p" });
    } finally {
      store.close();
    }
  });

  it("keeps the rows as read on a dry run, its drops said", async () => {
    const store = new Store(join(dir, "registry.sqlite"));
    try {
      const file = join(dir, "standing", "record.json");
      const dry = seeding(store);
      await seedStandingRecord(PDF, { write: false }, { ...dry.deps, record: recordFile(file) });
      const kept = JSON.parse(readFileSync(file, "utf8")) as { dropped: string | null; place: string | null }[];
      expect(kept).toHaveLength(8);
      expect(kept.filter((r) => r.dropped === "dead")).toHaveLength(1);
      expect(kept.filter((r) => r.dropped === "outside")).toMatchObject([{ place: "outside" }]);
      expect(store.bmoretgifHappeningsByHost("mobtownballroom.com")).toEqual([]);
    } finally {
      store.close();
    }
  });

  it("takes a row's venue link over a platform's listed before it", async () => {
    const store = new Store(join(dir, "registry.sqlite"));
    try {
      const two = '<page number="1"><text><b>standing happenings</b></text></page><page number="2"><text><a href="https://www.eventbrite.com/e/x-1">eventbrite</a></text><text><a href="https://wecankeepit.test/">wecankeepit.test</a></text><text>weekly Sat 11a</text></page>';
      const { deps, reads } = seeding(store);
      await seedStandingRecord(PDF, { write: true }, { ...deps, xml: async () => two });
      expect(reads).toEqual(["https://wecankeepit.test/"]);
      expect(store.bmoretgifHappeningsByHost("wecankeepit.test")).toHaveLength(1);
    } finally {
      store.close();
    }
  });

  it("refuses a file not named by an issue's Friday", async () => {
    await expect(seedStandingRecord("/x/record.pdf", { write: false }, seeding(null as never).deps)).rejects.toThrow(/not an issue's PDF/);
  });
});
