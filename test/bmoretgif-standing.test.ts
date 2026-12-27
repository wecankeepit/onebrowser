import { describe, expect, it } from "vitest";
import { HISTORY_WEEKENDS, STANDING_SCHEMA, repeatIn, seriesRepeats, standingEvidence, standingPrompt, validateStanding, type StandingCase, judgedRepeat, recordMatch, rowMatch, standingThisWeekend } from "../src/bmoretgif/standing.ts";
import type { BmoretgifHappening, BmoretgifRepeat } from "../src/store/index.ts";

const base: StandingCase = { title: "Farmers’ Market", start: "2026-10-31T09:00", venue: "Museum of Industry pavilion", words: [{ source: "SoBo Post", text: "Farmers’ Market, Museum of Industry pavilion. Produce, flowers, baked goods. 9am-1pm." }], repeats: [], history: [] };

describe("the standing judgment", () => {
  it("is asked only on evidence: its page's later days, its curators' words saying it repeats, or its host's history of it", () => {
    expect(standingEvidence(base)).toBe(false);
    expect(standingEvidence({ ...base, repeats: ["2026-11-07", "2026-11-14"] })).toBe(true);
    expect(standingEvidence({ ...base, words: [{ source: "Balt Show Place", text: "Swing Night. Every Friday, 7PM, $10 @ Mobtown Ballroom" }] })).toBe(true);
    expect(standingEvidence({ ...base, words: [{ source: "x", text: "Bike Party, the first Friday of each month." }] })).toBe(true);
    // Run 57's Friday Nite Smorgasbord (030a00d): its venue's page, "on Fridays"; a single Friday is none.
    expect(standingEvidence({ ...base, words: [{ source: "x", text: "Join us on Fridays for Smorgasbord Night at Old Major!" }] })).toBe(true);
    expect(standingEvidence({ ...base, words: [{ source: "x", text: "Join us on Friday for Smorgasbord Night at Old Major!" }] })).toBe(false);
    // Run 57's F.U.N. happy hour (1bcf553 (i)): a fortnightly night, said every way.
    for (const text of ["Come join FUN Baltimore biweekly at Old Major", "a bi-weekly happy hour", "every two weeks at 7pm", "every 2 weeks", "every other week", "every other Friday"]) expect(standingEvidence({ ...base, words: [{ source: "x", text }] }), text).toBe(true);
    // History of another happening on the host is none of its own.
    expect(standingEvidence({ ...base, history: [{ title: "Halloween Party", kind: "one-weekend", firstSeen: "2026-10-23", lastSeen: "2026-10-23", weekends: 1 }] })).toBe(false);
    expect(standingEvidence({ ...base, history: [{ title: "Farmers' Market", kind: "one-weekend", firstSeen: "2026-10-03", lastSeen: "2026-10-24", weekends: 4 }] })).toBe(true);
  });

  it("asks in the ruling's words: two sightings are no recurrence, yearly is never standing", () => {
    const { system, user } = standingPrompt({ ...base, repeats: ["2026-11-07", "2026-11-14"] }, ["A farmers' market is standing."]);
    expect(system).toContain("Two sightings are no recurrence: a class, a workshop or a party seen on two weekends is not standing unless its own words say it repeats.");
    expect(system).toContain("An annual happening is not standing.");
    expect(system).toContain("- A farmers' market is standing.");
    expect(user).toContain("Its page lists it again on: Sat, Nov 7; Sat, Nov 14");
    expect(JSON.stringify(STANDING_SCHEMA)).toContain('"enum":["page","words","history"]');
  });

  it("holds its answer to the evidence: words quoted that say it repeats; its page's later days; history only from three weekends", () => {
    const swing: StandingCase = { ...base, title: "Swing Night", words: [{ source: "Balt Show Place", text: "Swing Night. Every Friday, 7PM, $10 @ Mobtown Ballroom" }] };
    expect(validateStanding({ standing: true, recurs: "weekly", evidence: "words", quote: "Every Friday", reason: "its curator says so" }, swing)).toEqual({ standing: true, recurs: "weekly", evidence: "words", quote: "Every Friday", reason: "its curator says so" });
    // A quote not its curators', or one that says no repeat: not taken.
    expect(validateStanding({ standing: true, evidence: "words", quote: "Every Saturday", reason: "r" }, swing)).toBeNull();
    expect(validateStanding({ standing: true, evidence: "words", quote: "7PM, $10", reason: "r" }, swing)).toBeNull();
    // Its page's later days, when it has them.
    expect(validateStanding({ standing: true, evidence: "page", reason: "its page lists it again" }, { ...base, repeats: ["2026-11-07", "2026-11-14"] })).toMatchObject({ evidence: "page", recurs: "weekly", quote: "its page lists it again on Sat, Nov 7; Sat, Nov 14" });
    expect(validateStanding({ standing: true, evidence: "page", reason: "r" }, base)).toBeNull();
    // Run 40's pot painting: two weekends of its host's history are no recurrence; three of the same happening are.
    const pot: StandingCase = { ...base, title: "Jack-O’-Lantern Pot Painting", history: [{ title: "Jack-O'-Lantern Pot Painting", kind: "one-weekend", firstSeen: "2026-10-23", lastSeen: "2026-10-30", weekends: 2 }] };
    expect(validateStanding({ standing: true, evidence: "history", reason: "seen on two weekends" }, pot)).toBeNull();
    const often = { ...pot, history: [{ ...pot.history[0]!, weekends: HISTORY_WEEKENDS }] };
    expect(validateStanding({ standing: true, recurs: "monthly", evidence: "history", reason: "seen three weekends" }, often)).toMatchObject({ evidence: "history", recurs: "monthly", quote: "Jack-O'-Lantern Pot Painting [one-weekend, 3 weekends, 2026-10-23 to 2026-10-30]" });
    // Not standing, or no evidence named: none.
    expect(validateStanding({ standing: false, reason: "a class" }, often)).toBeNull();
    expect(validateStanding({ standing: true, reason: "sounds weekly" }, often)).toBeNull();
    expect(validateStanding(null, often)).toBeNull();
  });

  /** Run 58, card m: Monthly Bingo (SoBo Post) and Baltimore Plant Swap (a monthly Sunday) stayed cards. */
  it("takes a title that says it repeats as its words, a monthly Sunday as monthly, and a words quote whatever evidence it is named", () => {
    const bingo: StandingCase = { ...base, title: "Monthly Bingo", start: "2026-11-13T19:00", words: [{ source: "the description written of it", text: "Bingo at the church, with refreshments." }] };
    expect(standingEvidence(bingo)).toBe(true);
    expect(standingEvidence({ ...bingo, title: "Bingo Night" })).toBe(false);
    const { system, user } = standingPrompt(bingo);
    expect(user).toContain("its title says: Monthly Bingo");
    expect(system).toContain("monthly on the same day of the week, any day, Saturday and Sunday too");
    expect(system).toContain('a title that says it repeats ("Monthly Bingo", "Weekly Jazz Jam") is its own words');
    expect(JSON.stringify(STANDING_SCHEMA)).toContain("Saturday and Sunday too");
    expect(validateStanding({ standing: true, recurs: "monthly", evidence: "words", quote: "Monthly Bingo", reason: "its title" }, bingo)).toMatchObject({ evidence: "words", recurs: "monthly", quote: "Monthly Bingo" });
    expect(validateStanding({ standing: true, recurs: "monthly", evidence: "words", quote: "Monthly Bingo", reason: "r" }, { ...bingo, title: "Bingo Night" })).toBeNull();
    // The late call's words are "its own page": a model naming them "page", no later days shown, is held to the words.
    const swap: StandingCase = { ...base, title: "Baltimore Plant Swap", start: "2026-11-15T12:00", words: [{ source: "its own page", text: "Baltimore Plant Swap Nov. 15 • 12:00 pm - 5:00 pm A monthly exchange of plants, cuttings, and supplies!" }] };
    expect(validateStanding({ standing: true, recurs: "monthly", evidence: "page", quote: "A monthly exchange of plants", reason: "its page" }, swap)).toMatchObject({ evidence: "words", recurs: "monthly", quote: "A monthly exchange of plants" });
    expect(validateStanding({ standing: true, recurs: "monthly", evidence: "history", quote: "A monthly exchange of plants", reason: "r" }, swap)).toMatchObject({ evidence: "words" });
    expect(validateStanding({ standing: true, recurs: "monthly", evidence: "page", quote: "cuttings, and supplies", reason: "r" }, swap)).toBeNull();
  });
});

/** 3eaf3eb: a listing is the record's standing row by its venue, its day, its week and its time. */
describe("a listing matched to the record's standing section", () => {
  const happening = (over: Partial<BmoretgifHappening> = {}): BmoretgifHappening => ({ id: 7, sponsor_host: "mobtownballroom.test", title: "Swing Night", first_seen: "2026-03-27", last_seen: "2026-03-27", kind: "standing", primary_url: "https://www.mobtownballroom.test/", ticket_url: null, youtube_url: null, place_id: null, decided_by: "record", notes: null, ...over });
  const rule = (over: Partial<BmoretgifRepeat & { happening: BmoretgifHappening }> = {}) => ({ happening_id: 7, recurs: "weekly" as const, weekdays: ["Mon", "Fri"] as BmoretgifRepeat["weekdays"], ordinal: null, time: "19:00", since: null, through: null, except: null, words: "weekly Mon and Fri 7p", link: "https://www.mobtownballroom.test/", link_checked_at: null, link_alive: null, decided_by: "record", updated_at: "x", happening: happening(), ...over });
  const at = ["https://mobtownballroom.test/events/swing"];

  it("matches by its venue's host or link, one of its days and its time within an hour", () => {
    expect(recordMatch([rule()], at, "2026-11-06T19:30")?.happening_id).toBe(7);
    expect(recordMatch([rule()], ["https://www.mobtownballroom.test/?ref=x"], "2026-11-06T19:00")?.happening_id).toBe(7);
    // A row with no host is matched by its link alone.
    expect(recordMatch([rule({ happening: happening({ sponsor_host: "" }) })], ["https://mobtownballroom.test"], "2026-11-06T19:00")?.happening_id).toBe(7);
    expect(recordMatch([rule({ happening: happening({ sponsor_host: "" }) })], at, "2026-11-06T19:00")).toBeNull();
    // Another venue, another day, more than an hour off: none.
    expect(recordMatch([rule()], ["https://otherhall.test/swing"], "2026-11-06T19:00")).toBeNull();
    expect(recordMatch([rule()], at, "2026-11-07T19:00")).toBeNull();
    expect(recordMatch([rule()], at, "2026-11-06T21:00")).toBeNull();
    // A rule with no time, or a listing with none, matches by day alone.
    expect(recordMatch([rule({ time: null })], at, "2026-11-06T22:00")?.happening_id).toBe(7);
    expect(recordMatch([rule()], at, "2026-11-06")?.happening_id).toBe(7);
    // By its place once known (a5c0cfd (c)), whatever its links: the row's place, never another's or none.
    expect(recordMatch([rule({ happening: happening({ place_id: 31 }) })], ["https://otherhall.test/"], "2026-11-06T19:00", 31)?.happening_id).toBe(7);
    expect(recordMatch([rule({ happening: happening({ place_id: 31 }) })], ["https://otherhall.test/"], "2026-11-06T19:00", 32)).toBeNull();
    expect(recordMatch([rule()], ["https://otherhall.test/"], "2026-11-06T19:00", 31)).toBeNull();
  });

  it("takes a monthly rule's week, its dates and its skipped months; never an irregular one or collation's", () => {
    const first = rule({ recurs: "monthly", weekdays: ["Fri"], ordinal: "first", time: "21:00", words: "monthly first Fri 9p" });
    expect(recordMatch([first], at, "2026-11-06T21:00")?.happening_id).toBe(7);
    expect(recordMatch([first], at, "2026-11-13T21:00")).toBeNull();
    const last = rule({ recurs: "monthly", weekdays: ["Fri"], ordinal: "last", time: "19:00" });
    expect(recordMatch([last], at, "2026-11-27T19:00")?.happening_id).toBe(7);
    expect(recordMatch([last], at, "2026-11-20T19:00")).toBeNull();
    expect(recordMatch([rule({ through: "2026-10-31" })], at, "2026-11-06T19:00")).toBeNull();
    expect(recordMatch([rule({ since: "2026-12-01" })], at, "2026-11-06T19:00")).toBeNull();
    expect(recordMatch([rule({ except: "Nov-Feb" })], at, "2026-11-06T19:00")).toBeNull();
    expect(recordMatch([rule({ except: "Jan,Feb" })], at, "2026-11-06T19:00")?.happening_id).toBe(7);
    // A month inside a range wrapping the year.
    expect(recordMatch([rule({ except: "Nov-Feb" })], at, "2026-12-04T19:00")).toBeNull();
    expect(recordMatch([rule({ recurs: "irregular", weekdays: ["Fri"] })], at, "2026-11-06T19:00")).toBeNull();
    expect(recordMatch([rule({ decided_by: "collation" })], at, "2026-11-06T19:00")).toBeNull();
  });

  /** The manager's card l on run 58: Family Game Night, a card and also collation's row of it. */
  it("matches collation's own fresh row by its title as well, and by its place's name; never the record's", () => {
    const weekend = { fri: "2026-11-13", sat: "2026-11-14", sun: "2026-11-15" };
    const own = rule({ decided_by: "collation", weekdays: ["Fri"], time: "18:00", words: "weekly Fri 6p", link: null, happening: happening({ title: "Family Game Night", sponsor_host: "rec1.test", place_id: 395, last_seen: "2026-11-06", decided_by: "collation" }) });
    const game = { title: "Family Game Night", start: "2026-11-13T18:00", links: ["https://secure.rec1.test/"] };
    expect(rowMatch([own], game, weekend)?.happening_id).toBe(7);
    // Its title another's at the same venue; another day; more than an hour off: none.
    expect(rowMatch([own], { ...game, title: "Teen Art Night" }, weekend)).toBeNull();
    expect(rowMatch([own], { ...game, start: "2026-11-14T18:00" }, weekend)).toBeNull();
    expect(rowMatch([own], { ...game, start: "2026-11-13T19:30" }, weekend)).toBeNull();
    // Another site: by its place, or its place's name the listing's venue ("The" and marks aside).
    const elsewhere = { ...game, links: ["https://elsewhere.test/"] };
    expect(rowMatch([own], elsewhere, weekend)).toBeNull();
    expect(rowMatch([own], { ...elsewhere, place: 395 }, weekend)?.happening_id).toBe(7);
    const names = (id: number) => (id === 395 ? "Ella Bailey Recreation Center" : null);
    expect(rowMatch([own], { ...elsewhere, venue: "The Ella Bailey Recreation Center." }, weekend, names)?.happening_id).toBe(7);
    expect(rowMatch([own], { ...elsewhere, venue: "Another Rec Center" }, weekend, names)).toBeNull();
    // Stale past COLLATION_FRESH_WEEKENDS, as the section has it; one `keep` refuses; the record's: none.
    expect(rowMatch([own], game, { fri: "2027-01-08", sat: "2027-01-09", sun: "2027-01-10" })).toBeNull();
    expect(rowMatch([own], game, weekend, names, () => false)).toBeNull();
    expect(rowMatch([{ ...own, decided_by: "record" }], game, weekend)).toBeNull();
  });
});

/** 3eaf3eb: the web issue's standing section, the record's rows that fall on the weekend. */
describe("the record's rows on a weekend", () => {
  const WEEKEND = { fri: "2026-11-06", sat: "2026-11-07", sun: "2026-11-08" };
  const happening = (over: Partial<BmoretgifHappening> = {}): BmoretgifHappening => ({ id: 7, sponsor_host: "mobtownballroom.test", title: "Swing Night", first_seen: "2026-03-27", last_seen: "2026-03-27", kind: "standing", primary_url: "https://www.mobtownballroom.test/", ticket_url: null, youtube_url: null, place_id: 3, decided_by: "record", notes: null, ...over });
  const rule = (over: Partial<BmoretgifRepeat & { happening: BmoretgifHappening }> = {}) => ({ happening_id: 7, recurs: "weekly" as const, weekdays: ["Mon", "Fri"] as BmoretgifRepeat["weekdays"], ordinal: null, time: "19:00", since: null, through: null, except: null, words: "weekly Mon and Fri 7p", link: "https://www.mobtownballroom.test/", link_checked_at: null, link_alive: null, decided_by: "record", updated_at: "x", happening: happening(), ...over });

  it("lists each at its days of the weekend and its time, its place named, its words and link", () => {
    expect(standingThisWeekend([rule()], WEEKEND, (id) => (id === 3 ? "Mobtown Ballroom" : null))).toEqual([{ title: "Swing Night", venue: "Mobtown Ballroom", words: "weekly Mon and Fri 7p", links: ["https://www.mobtownballroom.test/"], starts: ["2026-11-06T19:00"], lastSeen: "2026-03-27", from: "record" }]);
    expect(standingThisWeekend([rule({ weekdays: ["Sat", "Sun"], time: null })], WEEKEND)[0]!.starts).toEqual(["2026-11-07", "2026-11-08"]);
  });

  it("leaves out one that falls on none of its days, past its dates, in a skipped month, or whose link was found dead; an irregular one every weekend", () => {
    expect(standingThisWeekend([rule({ weekdays: ["Mon"] })], WEEKEND)).toEqual([]);
    expect(standingThisWeekend([rule({ recurs: "monthly", weekdays: ["Fri"], ordinal: "second" })], WEEKEND)).toEqual([]);
    expect(standingThisWeekend([rule({ recurs: "monthly", weekdays: ["Fri"], ordinal: "first" })], WEEKEND)).toHaveLength(1);
    expect(standingThisWeekend([rule({ through: "2026-10-31" })], WEEKEND)).toEqual([]);
    expect(standingThisWeekend([rule({ since: "2026-11-07", weekdays: ["Fri", "Sat"] })], WEEKEND)[0]!.starts).toEqual(["2026-11-07T19:00"]);
    expect(standingThisWeekend([rule({ except: "Nov-Feb" })], WEEKEND)).toEqual([]);
    expect(standingThisWeekend([rule({ link_alive: false })], WEEKEND)).toEqual([]);
    expect(standingThisWeekend([rule({ link_alive: true })], WEEKEND)).toHaveLength(1);
    expect(standingThisWeekend([rule({ recurs: "irregular", weekdays: [] })], WEEKEND)).toMatchObject([{ starts: [] }]);
    // Never at a day of its own, whatever it names.
    expect(standingThisWeekend([rule({ recurs: "irregular", weekdays: ["Fri"] })], WEEKEND)).toMatchObject([{ starts: [] }]);
    expect(standingThisWeekend([rule({ decided_by: "collation" })], WEEKEND)).toEqual([]);
  });
});

/** 845b880: the rule collation judged a standing listing by, as the store keeps it. */
describe("a rule collation judged", () => {
  it("is the listing's weekday and time, a monthly one's week too, written as the record writes them", () => {
    expect(judgedRepeat("2026-11-06T20:00", "weekly")).toEqual({ recurs: "weekly", weekdays: ["Fri"], ordinal: null, time: "20:00", since: null, through: null, except: null, words: "weekly Fri 8p", link: null, link_checked_at: null, link_alive: null, decided_by: "collation" });
    expect(judgedRepeat("2026-11-07T09:30", "monthly")).toMatchObject({ weekdays: ["Sat"], ordinal: "first", time: "09:30", words: "monthly first Sat 9:30a" });
    expect(judgedRepeat("2026-11-29T12:00", "monthly")).toMatchObject({ ordinal: "last", words: "monthly last Sun 12p" });
    expect(judgedRepeat("2026-11-20", "weekly")).toMatchObject({ weekdays: ["Fri"], time: null, words: "weekly Fri" });
  });

  it("is shown on a later weekend while sighted within eight, not after", () => {
    const WEEKEND = { fri: "2026-11-06", sat: "2026-11-07", sun: "2026-11-08" };
    const row = (lastSeen: string) => ({ ...judgedRepeat("2026-09-18T20:00", "weekly"), happening_id: 9, updated_at: "x", happening: { id: 9, sponsor_host: "bar.test", title: "Trivia Night", first_seen: "2026-09-18", last_seen: lastSeen, kind: "standing" as const, primary_url: "https://bar.test/trivia", ticket_url: null, youtube_url: null, place_id: null, decided_by: "collation", notes: null } });
    expect(standingThisWeekend([row("2026-09-11")], WEEKEND)).toMatchObject([{ title: "Trivia Night", starts: ["2026-11-06T20:00"], from: "collation" }]);
    expect(standingThisWeekend([row("2026-09-04")], WEEKEND)).toEqual([]);
  });
});

/** 1bcf553 (i): GBDSA's P.O.C. Happy Hour, its Wix page's "2 Times Fri, Nov 6 - Fri, Dec 4". */
describe("a series' own page", () => {
  const weekend = { fri: "2026-11-06", sat: "2026-11-07", sun: "2026-11-08" };
  it("gives its last day after the weekend, of two or more times, its year turning when its month is earlier", () => {
    expect(seriesRepeats("POC Happy Hour\n2 Times Fri, Nov 6 - Fri, Dec 4\nAnd the DSA Lounge", weekend)).toEqual(["2026-12-04"]);
    expect(seriesRepeats("6 times Saturday, Nov. 7 – Saturday, Dec. 12", weekend)).toEqual(["2026-12-12"]);
    expect(seriesRepeats("2 Times Fri, Dec 4 - Fri, Jan 1", { fri: "2026-12-04", sat: "2026-12-05", sun: "2026-12-06" })).toEqual(["2027-01-01"]);
    // Once, or ending this weekend, or no series: none.
    expect(seriesRepeats("1 Times Fri, Nov 6 - Fri, Dec 4", weekend)).toEqual([]);
    expect(seriesRepeats("2 Times Fri, Nov 6 - Sat, Nov 7", weekend)).toEqual([]);
    expect(seriesRepeats("POC Happy Hour, Fri, Nov 6", weekend)).toEqual([]);
    expect(seriesRepeats("2 Times Fri, Nov 6 - Fri, Foo 4", weekend)).toEqual([]);
  });
});

/** 030a00d (g): the repeat of a happening the owner moved to standing, from its words. */
describe("a repeat in its words", () => {
  it("is monthly for a month or a week of it, weekly for any other repeat, else none", () => {
    for (const text of ["Bike Party, the first Friday of the month", "monthly at Old Major", "every month on a Saturday", "2nd Sundays"]) expect(repeatIn(text), text).toBe("monthly");
    for (const text of ["every Friday", "Join us on Fridays", "biweekly happy hour", "weekly trivia"]) expect(repeatIn(text), text).toBe("weekly");
    expect(repeatIn("Karaoke, reading and board games")).toBeNull();
  });
});
