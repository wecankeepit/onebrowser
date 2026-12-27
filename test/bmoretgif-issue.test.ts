/**
 * M40 piece 3, the parts that need no browser and no model: the doc's start
 * label, the map link, the blurb's no-copy rule, the matching's validation,
 * the happenings' ids, an image's size from its bytes, and the issue file.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { blurbProblem, doorsAndShow, statedDayRange, clockedStarts, dayLabel, placeHappening, type PlacedListing, runLabel, startsFromLabel, weekendStarts, stockOpening, happeningIds, joinRuns, mapUrlFor, startLabel, type Issue, presents, venuesAgree, withoutVenue, pageLabels, withoutLabel, rankedStart, rankedWords, clockWords } from "../src/bmoretgif/issue.ts";
import { imageSize } from "../src/bmoretgif/image-size.ts";
import { BmoretgifFiles } from "../src/bmoretgif/files.ts";

describe("the start label", () => {
  it("is the doc's: day, then the hour with a or p, noon and midnight by name, minutes when not on the hour", () => {
    expect(startLabel("2026-10-23T11:30")).toBe("Fri 11:30a");
    expect(startLabel("2026-10-23T18:00")).toBe("Fri 6p");
    expect(startLabel("2026-10-24T12:00")).toBe("Sat noon");
    expect(startLabel("2026-10-24T00:00")).toBe("Sat midnight");
    expect(startLabel("2026-10-25T12:15")).toBe("Sun 12:15p");
    expect(startLabel("2026-10-25T00:30")).toBe("Sun 12:30a");
    expect(startLabel("2026-10-25")).toBe("Sun");
  });

  it("names later starts in brackets, once each", () => {
    expect(dayLabel(["2026-10-24T12:00", "2026-10-23T18:00"])).toBe("Fri 6p (also Sat noon)");
    expect(dayLabel(["2026-10-23T18:00", "2026-10-23T18:00"])).toBe("Fri 6p");
    expect(dayLabel(["2026-10-23T18:00", "2026-10-24T12:00", "2026-10-25T12:00"])).toBe("Fri 6p (also Sat noon, Sun noon)");
    expect(dayLabel([])).toBe("");
  });

  /** Assembly 2: "Fri (also Fri 8p)", a curator's bare day beside the event's own clock. */
  it("drops a day without a clock where the same day has one, so a clockless lead takes its earliest clocked member's", () => {
    expect(dayLabel(["2026-10-23", "2026-10-23T20:00"])).toBe("Fri 8p");
    expect(dayLabel(["2026-10-23", "2026-10-23T11:00", "2026-10-24T20:00", "2026-10-25T15:00"])).toBe("Fri 11a (also Sat 8p, Sun 3p)");
    // A bare day with no clock on it stays.
    expect(dayLabel(["2026-10-23", "2026-10-24T20:00"])).toBe("Fri (also Sat 8p)");
    // A later start on the first's day by its time alone, as the archive writes it.
    expect(dayLabel(["2026-10-23T18:00", "2026-10-23T21:00", "2026-10-24T12:00"])).toBe("Fri 6p (also 9p, Sat noon)");
    expect(dayLabel(["2026-10-23", "2026-10-23T11:00", "2026-10-23T15:00"])).toBe("Fri 11a (also 3p)");
    expect(clockedStarts(["2026-10-23T20:00", "2026-10-23", "2026-10-24"])).toEqual(["2026-10-23T20:00", "2026-10-24"]);
  });
});

describe("the sections, by the two-section principle and the Friday arrival", () => {
  // The manager's ruling on run 40: a run a page stamped with Thursday, the day it was read, its end unknown, covers the
  // weekend's days, for its own or its detail page to time and date.
  it("places a run begun before Friday with its end unknown on the weekend's days", () => {
    expect(placeHappening([{ start: "2026-10-22", end: null, oneWeekend: false, occurs: "performances" }], W)).toEqual({ section: "one-weekend", starts: ["2026-10-23", "2026-10-24", "2026-10-25"] });
  });

  const W = { fri: "2026-10-23", sat: "2026-10-24", sun: "2026-10-25" };
  const l = (start: string, end: string | null, oneWeekend: boolean, weekendStarts: string[] = []) => ({ start, end, oneWeekend, weekendStarts });

  it("puts a run with performances this weekend in multi-weekend, at those performances, through its last day", () => {
    const run = l("2026-10-09T20:00", "2026-11-08", false, ["2026-10-23T20:00", "2026-10-24T20:00", "2026-10-25T14:00"]);
    expect(placeHappening([run], W)).toEqual({ section: "multi-weekend", starts: ["2026-10-23T20:00", "2026-10-24T20:00", "2026-10-25T14:00"], through: "2026-11-08" });
    // A curator's single showing of it joins the run's own.
    expect(placeHappening([run, l("2026-10-24T15:00", null, true)], W)).toMatchObject({ section: "multi-weekend", starts: ["2026-10-23T20:00", "2026-10-24T15:00", "2026-10-24T20:00", "2026-10-25T14:00"] });
  });

  it("lists an exhibition once, on its launch weekend, at its opening; after that it is left out", () => {
    const opensFriday = l("2026-10-23", "2026-12-20", false);
    expect(placeHappening([opensFriday], W)).toEqual({ section: "one-weekend", starts: ["2026-10-23"] });
    // Its reception, from another curator, is the opening, not a performance (its listing carries its own start, as validateListings gives it).
    expect(placeHappening([opensFriday, l("2026-10-23T18:00", "2026-10-23T21:00", true, ["2026-10-23T18:00"])], W)).toEqual({ section: "one-weekend", starts: ["2026-10-23", "2026-10-23T18:00"] });
    expect(placeHappening([l("2026-10-01", "2026-11-30", false)], W)).toEqual({ excluded: "exhibition" });
  });

  it("counts a Friday start before 2:30 p.m. only when it ends after", () => {
    expect(placeHappening([l("2026-10-23T11:00", null, true)], W)).toEqual({ excluded: "early-friday" });
    expect(placeHappening([l("2026-10-23T11:00", "2026-10-23T13:00", true)], W)).toEqual({ excluded: "early-friday" });
    expect(placeHappening([l("2026-10-23T11:00", "2026-10-23T17:00", true)], W)).toEqual({ section: "one-weekend", starts: ["2026-10-23T11:00"] });
    // A later start keeps it; a clockless Friday is open all day; Saturday morning is no concern.
    expect(placeHappening([l("2026-10-23T11:00", null, true), l("2026-10-24T11:00", null, true)], W)).toEqual({ section: "one-weekend", starts: ["2026-10-24T11:00"] });
    expect(placeHappening([l("2026-10-23", null, true)], W)).toEqual({ section: "one-weekend", starts: ["2026-10-23"] });
    expect(placeHappening([l("2026-10-23T14:30", null, true)], W)).toEqual({ section: "one-weekend", starts: ["2026-10-23T14:30"] });
    // A run's Friday matinee goes the same way.
    expect(placeHappening([l("2026-10-01T20:00", "2026-11-01", false, ["2026-10-23T11:00", "2026-10-24T20:00"])], W)).toMatchObject({ starts: ["2026-10-24T20:00"] });
  });

  /** Issue 4, 23 October 2026: four runs placed, two of them wrongly; two of three exhibitions wrongly left out. */
  it("places issue 4's cases as the principle says: only a run reaching another weekend is a run, by how it occurs", () => {
    const o = (start: string, end: string | null, occurs: PlacedListing["occurs"], weekendStarts: string[] = []) => ({ start, end, oneWeekend: false, weekendStarts, occurs });
    // A festival Thursday to Saturday of this week is this weekend's own, at its weekend times, or its days without them.
    expect(placeHappening([o("2026-10-22", "2026-10-24", "once", ["2026-10-23T19:00", "2026-10-24T12:00"])], W)).toEqual({ section: "one-weekend", starts: ["2026-10-23T19:00", "2026-10-24T12:00"] });
    expect(placeHappening([o("2026-10-22", "2026-10-24", undefined)], W)).toEqual({ section: "one-weekend", starts: ["2026-10-23", "2026-10-24"] });
    // A one-time talk whose page gives its series' end: at its own start, not every day of the weekend.
    expect(placeHappening([o("2026-10-23T16:30", "2026-10-31T19:00", "once", ["2026-10-23T16:30", "2026-10-24T16:30", "2026-10-25T16:30"])], W)).toEqual({ section: "one-weekend", starts: ["2026-10-23T16:30"] });
    // Grouped with the exhibition it belongs to, the talk is still this weekend's, at its start.
    expect(placeHappening([o("2026-09-01", "2026-11-30", "hours"), o("2026-10-23T16:30", "2026-10-31T19:00", "once")], W)).toEqual({ section: "one-weekend", starts: ["2026-10-23T16:30"] });
    // A play's run with no times given this weekend is still a run.
    expect(placeHappening([o("2026-10-09", "2026-11-08", "performances")], W)).toEqual({ section: "multi-weekend", starts: [], through: "2026-11-08" });
    expect(runLabel([], "2026-11-08")).toBe("through Nov 8");
    // A run open during hours is an exhibition, whatever times its page shows.
    expect(placeHappening([o("2026-10-10", "2027-02-21", "hours", ["2026-10-23T10:00"])], W)).toEqual({ excluded: "exhibition" });
    // The run that is one: performances reaching next weekend.
    expect(placeHappening([o("2026-10-23T19:30", "2026-10-31", "performances", ["2026-10-23T19:30", "2026-10-24T19:30", "2026-10-25T14:00"])], W)).toEqual({ section: "multi-weekend", starts: ["2026-10-23T19:30", "2026-10-24T19:30", "2026-10-25T14:00"], through: "2026-10-31" });
    // Ending this weekend after beginning last week's: it reached last weekend, so a run.
    expect(placeHappening([o("2026-10-16T20:00", "2026-10-25", "performances", ["2026-10-24T20:00"])], W)).toMatchObject({ section: "multi-weekend", through: "2026-10-25" });
  });

  it("labels a run as the archive does: a day's times joined, days with the same times run together, then its last day", () => {
    expect(runLabel(["2026-10-23T20:00", "2026-10-24T20:00", "2026-10-25T14:00"], "2026-11-08")).toBe("Fri-Sat 8p, Sun 2p through Nov 8");
    expect(runLabel(["2026-10-24T14:00", "2026-10-24T19:30", "2026-10-25T14:00", "2026-10-25T19:00"], "2027-04-19")).toBe("Sat 2p & 7:30p, Sun 2p & 7p through Apr 19");
    expect(runLabel(["2026-10-23T19:30", "2026-10-24T15:00", "2026-10-24T19:30", "2026-10-25T15:00"], "2026-10-25")).toBe("Fri 7:30p, Sat 3p & 7:30p, Sun 3p through Oct 25");
    // Friday and Sunday alike are not run together across Saturday.
    expect(runLabel(["2026-10-23T20:00", "2026-10-25T20:00"], "2026-11-01")).toBe("Fri 8p, Sun 8p through Nov 1");
    expect(runLabel(["2026-10-23T20:00", "2026-10-24T20:00", "2026-10-25T20:00"], "2026-11-01")).toBe("Fri-Sun 8p through Nov 1");
  });
});

describe("a label's starts, read back (plan ef71ef8)", () => {
  const W57 = { fri: "2026-11-06", sat: "2026-11-07", sun: "2026-11-08" };
  const DAYS = ["2026-11-05", "2026-11-06", "2026-11-07", "2026-11-08", "2026-11-09"];
  const CLOCKS = [null, "00:00", "00:30", "09:00", "11:30", "12:00", "12:15", "13:00", "18:05", "19:30", "23:59"];
  /** Start sets over Thursday to Monday, from a fixed seed: every writer's label for them. */
  const sets = (() => {
    let seed = 57;
    const next = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648), seed % n);
    return Array.from({ length: 600 }, () => Array.from({ length: 1 + next(5) }, () => {
      const clock = CLOCKS[next(CLOCKS.length)];
      const day = DAYS[next(DAYS.length)]!;
      return clock ? `${day}T${clock}` : day;
    }));
  })();

  it("reads every label dayLabel writes back to the weekend's starts it was written from", () => {
    for (const starts of sets) {
      const label = dayLabel(starts);
      expect(startsFromLabel(label, W57), label).toEqual(weekendStarts(starts, W57));
      // A doors time and a standing card's repeat are no starts.
      expect(startsFromLabel(`${label}, doors 6:30p`, W57), label).toEqual(weekendStarts(starts, W57));
      expect(startsFromLabel(`${label} · weekly`, W57), label).toEqual(weekendStarts(starts, W57));
    }
    expect(weekendStarts(["2026-11-06T18:00", "2026-11-06", "2026-11-05T20:00", "2026-11-07"], W57)).toEqual(["2026-11-06T18:00", "2026-11-07"]);
  });

  it("reads every label runLabel writes back to its starts on the weekend's three days", () => {
    for (const starts of sets) {
      const label = runLabel(starts, "2026-11-22");
      expect(startsFromLabel(label, W57), label).toEqual(weekendStarts(starts, W57));
    }
    expect(startsFromLabel("Thu-Sat 8p, Sun 2p & 7p through Nov 15", W57)).toEqual(["2026-11-06T20:00", "2026-11-07T20:00", "2026-11-08T14:00", "2026-11-08T19:00"]);
    expect(startsFromLabel("Sat-Mon through Dec 1", W57)).toEqual(["2026-11-07", "2026-11-08"]);
    expect(startsFromLabel("through Nov 8", W57)).toEqual([]);
  });

  it("reads run 57's labels, each back to the label written from it", () => {
    // Every day label of run 57's issue (2026-11-06), as it was written.
    const run57 = ["Fri 10p", "Fri 11p", "Fri 4p", "Fri 5:30p", "Fri 5p", "Fri 6:30p", "Fri 6p", "Fri 6p (also Sat 6p, Sat 9p)", "Fri 7:30p", "Fri 7:30p (also Sat 2p, Sat 7:30p, Sun 2p)", "Fri 7:30p, doors 7p", "Fri 7p", "Fri 7p (also 9p)", "Fri 7p (also Sat 7p)", "Fri 8:30p", "Fri 8p", "Fri 8p (also Sun 3p)", "Fri 8p, doors 7p", "Fri 9a (also Sat 8a)", "Fri 9p", "Fri 9p (also Sat 9p)", "Fri noon (also Sat 7p, Sun 3p)", "Fri-Sat 7:30p, Sun 2p through Nov 15", "Fri-Sat 8p, Sun 2p through Nov 15", "Sat 10:15a", "Sat 10a", "Sat 11a", "Sat 1p", "Sat 2p", "Sat 3p", "Sat 4:30p", "Sat 4p", "Sat 5p", "Sat 6:30p", "Sat 6p", "Sat 7:30p", "Sat 7:30p, doors 7p", "Sat 7a", "Sat 7p", "Sat 7p, doors 6:30p", "Sat 8:30p", "Sat 8p, doors 7p", "Sat 9:30a", "Sat 9a", "Sat 9p", "Sat noon", "Sun 10:30a", "Sun 10a", "Sun 10a (also 11a, noon)", "Sun 11:30a", "Sun 11a", "Sun 1p", "Sun 2p", "Sun 3:30p", "Sun 3p", "Sun 4:30p", "Sun 4p", "Sun 5p", "Sun 6p", "Sun 7:30p", "Sun 7p", "Sun 7p, doors 6p", "Sun 8p", "Sun 8p, doors 7p", "Sun 9:30a", "Sun 9a through Nov 14", "Sun 9p", "Sun noon"];
    for (const label of run57) {
      const starts = startsFromLabel(label, W57);
      expect(starts.length, label).toBeGreaterThan(0);
      const [said, through] = label.split(/ (?=through )/);
      expect(through ? `${runLabel(starts, "2026-11-15").replace(/ through .*$/, "")} ${through}` : dayLabel(starts), label).toBe(said!.replace(/, doors \S+$/, "") + (through ? ` ${through}` : ""));
    }
    expect(startsFromLabel("Fri 6p (also Sat 6p, Sat 9p)", W57)).toEqual(["2026-11-06T18:00", "2026-11-07T18:00", "2026-11-07T21:00"]);
    expect(startsFromLabel("Sun 10a (also 11a, noon)", W57)).toEqual(["2026-11-08T10:00", "2026-11-08T11:00", "2026-11-08T12:00"]);
    expect(startsFromLabel("Sat 7p, doors 6:30p", W57)).toEqual(["2026-11-07T19:00"]);
    expect(startsFromLabel("Fri-Sat 7:30p, Sun 2p through Nov 15", W57)).toEqual(["2026-11-06T19:30", "2026-11-07T19:30", "2026-11-08T14:00"]);
    expect(startsFromLabel("Fri midnight (also Sat 12:30a)", W57)).toEqual(["2026-11-06T00:00", "2026-11-07T00:30"]);
    expect(startsFromLabel("Sat (also Sun 3p)", W57)).toEqual(["2026-11-07", "2026-11-08T15:00"]);
    // A label put out of order by hand reads in order.
    expect(startsFromLabel("Sun 3p (also Fri 6p, Sun 3p)", W57)).toEqual(["2026-11-06T18:00", "2026-11-08T15:00"]);
  });

  it("reads nothing from a label it cannot read", () => {
    for (const label of ["", "TBA", "Friday evening", "Fri 25p", "Fri 13p", "Fri 0p", "Fri 6:75p", "Fri 6p (also whenever)", "Nov 6", "Fri-Xyz 8p through Nov 15", "Fri 8p & late through Nov 15", "Fri 6p (also Sat 6p"]) {
      expect(startsFromLabel(label, W57), label).toEqual([]);
    }
  });
});

describe("the map link", () => {
  it("searches Google Maps on the venue and address, once each, and is null with nothing to search on", () => {
    expect(mapUrlFor("The Parkway", "5 W North Ave, Baltimore")).toBe("https://www.google.com/maps/search/?api=1&query=The%20Parkway%2C%205%20W%20North%20Ave%2C%20Baltimore");
    expect(mapUrlFor("Creative Alliance", "Creative Alliance, 3134 Eastern Ave")).toBe("https://www.google.com/maps/search/?api=1&query=Creative%20Alliance%2C%203134%20Eastern%20Ave");
    expect(mapUrlFor(null, "1 E Pratt St")).toBe("https://www.google.com/maps/search/?api=1&query=1%20E%20Pratt%20St");
    expect(mapUrlFor(null, null)).toBeNull();
    expect(mapUrlFor("  ", "")).toBeNull();
  });
});

describe("the blurb", () => {
  const source = "Join us Friday night for the opening of a new show of large-scale prints by six Baltimore artists, with live music from a local band and drinks.";
  /** The owner withdrew the no-copy rule (85150be): informative, engaging, truthful, from all the text retrieved. */
  it("is not empty; a source's own words are no fault, and its length is the page's, not a word count (c7e5d83)", () => {
    expect(blurbProblem("Six Baltimore printmakers open a big new show, with a band and drinks to go with it.")).toBeNull();
    expect(blurbProblem(`The opening of ${source.slice(17, 80)}`)).toBeNull();
    // "Get the Led Out", a curator's whole text, named in the blurb (ef96b7a's case).
    expect(blurbProblem("Get the Led Out plays Led Zeppelin's catalogue note for note, three guitars deep.")).toBeNull();
    expect(blurbProblem(Array.from({ length: 61 }, (_, i) => `w${i}`).join(" "))).toBeNull();
    expect(blurbProblem("   ")).toBe("it is empty");
    // Stock openings, which say nothing of the happening; a blurb that leads with the thing itself passes.
    expect(stockOpening("Join us for a night of song.")).toMatch(/opens with "Join"/);
    expect(stockOpening("Experience the harbor at dusk.")).toMatch(/opens with "Experience"/);
    expect(stockOpening("Don’t miss the parade.")).toMatch(/opens with "Don't miss"/);
    for (const opener of ["Attend", "Explore", "Visit", "Catch", "Enjoy", "Discover"]) expect(stockOpening(`${opener} the harbor at dusk.`)).toMatch(new RegExp(`opens with "${opener}"`));
    expect(stockOpening("“Join the parade,” says no one.")).toMatch(/opens with "Join"/);
    expect(stockOpening("A string trio plays its own songs.")).toBeNull();
    expect(stockOpening("Joiners and woodworkers show their furniture.")).toBeNull();
  });
});

describe("the runs, and the ids", () => {
  /** 23 October 2026: "Photograph 51" listed Friday, Saturday and Sunday by one curator, three entries where the doc has one. */
  it("joins one title at one place over the weekend into one run, and keeps two places apart", () => {
    const pool = [
      { id: "bmoreart:1", source: "bmoreart", title: "“Photograph 51” by Anna Ziegler", start: "2026-10-23", venue: null },
      { id: "bmoreart:2", source: "bmoreart", title: "\"Photograph 51\" by Anna Ziegler", start: "2026-10-24", venue: null },
      { id: "bmoreart:3", source: "bmoreart", title: "“Photograph 51” by Anna Ziegler", start: "2026-10-25", venue: "Iron Crow Theatre" },
      { id: "beat:1", source: "beat", title: "Open studio", start: "2026-10-24T12:00", venue: "Studio A" },
      { id: "beat:2", source: "beat", title: "Open studio", start: "2026-10-24T12:00", venue: "Studio B" },
    ];
    const singles = pool.map((l) => [l.id]);
    expect(joinRuns(singles, pool)).toEqual([["bmoreart:1", "bmoreart:2", "bmoreart:3"], ["beat:1"], ["beat:2"]]);
    // Plan 47f3dad: a venue named inside the other's is the same place; "Studio A" is not inside "Studio B".
    const church = [
      { id: "a:1", source: "a", title: "Saving Time", start: "2026-10-23", venue: "Lovely Lane" },
      { id: "b:1", source: "b", title: "Saving Time", start: "2026-10-24", venue: "Lovely Lane Church" },
    ];
    expect(joinRuns(church.map((l) => [l.id]), church)).toEqual([["a:1", "b:1"]]);
    expect(venuesAgree({ venue: "The Lovely Lane" }, { venue: "lovely lane church" })).toBe(true);
    expect(venuesAgree({ venue: "Lane" }, { venue: "Lovely Lanes" })).toBe(false);
    expect(venuesAgree({ venue: null, placeId: 3 }, { venue: "Elsewhere", placeId: 3 })).toBe(true);
    expect(venuesAgree({ venue: null }, { venue: null })).toBe(false);
    // Run 37: SoBo Post's venue as its page writes it, Balt Show Place's as its own.
    expect(venuesAgree({ venue: "The 8×10" }, { venue: "8x10" })).toBe(true);
    expect(venuesAgree({ venue: "The 8×10" }, { venue: "8 10 Club" })).toBe(false);
    // Run 37: SoBo Post's lines read as "Title, Venue": the venue cut from the title, which it repeats.
    expect(withoutVenue("Haunted Halloween, Ella Bailey Recreation Center", "Ella Bailey Recreation Center")).toBe("Haunted Halloween");
    expect(withoutVenue("Music: Flamingosis, The 8×10", "The 8×10")).toBe("Music: Flamingosis");
    expect(withoutVenue("Farmers’ Market, Baltimore Museum of Industry pavilion", "Baltimore Museum of Industry pavilion")).toBe("Farmers’ Market");
    // A last clause that is not its venue, a venue it does not end with, or nothing before it: the title as given.
    expect(withoutVenue("Preservation (Heidi Ross + Rachel Beetz), Emperor King Bishop", "Lovely Lane")).toBe("Preservation (Heidi Ross + Rachel Beetz), Emperor King Bishop");
    expect(withoutVenue("Varsity Football: DHHS Rams vs. Mervo", "Latrobe Park, Banner Field")).toBe("Varsity Football: DHHS Rams vs. Mervo");
    expect(withoutVenue(", Arteasy Studio", "Arteasy Studio")).toBe(", Arteasy Studio");
    expect(withoutVenue("Extended Shop Hours, Arteasy Studio", null)).toBe("Extended Shop Hours, Arteasy Studio");
    // Run 44: the Banner's "Title at Venue", its venue its own: each of its eleven cut to what comes before.
    const banner = JSON.parse(readFileSync("test/fixtures/bmoretgif/banner-at-venue-run-44.json", "utf8")) as { listings: { title: string; venue: string }[] };
    expect(banner.listings.map((l) => withoutVenue(l.title, l.venue))).toEqual([
      "A Halloween Ride with Bukoko Mikosudi",
      "All Black Trap or Treat",
      "Meluvigifu",
      "Dress as your favorite music artist",
      "Halloween Costume and Dance Party",
      "Heroes vs. Villains Halloween Party",
      "Monster Madness",
      "Monster Menagerie",
      "Rave to the Grave",
      "Vumego!",
      "‘80s and ‘90s Halloween Dance Party",
    ]);
    // The last " at " only, a word's own "at" never, and an "at" clause that is not its venue kept.
    expect(withoutVenue("Live at Lovely Lane at Ottobar", "Ottobar")).toBe("Live at Lovely Lane");
    expect(withoutVenue("Ottobar at Ottobar", "Ottobar")).toBe("Ottobar");
    expect(withoutVenue("Beat Battle Ottobar", "Ottobar")).toBe("Beat Battle Ottobar");
    expect(withoutVenue("Sports Watch Ravens at Bills", "Power Plant Live!")).toBe("Sports Watch Ravens at Bills");
    expect(withoutVenue("at Ottobar", "Ottobar")).toBe("at Ottobar");
    expect(withoutVenue("Monster Madness AT\u00a0Ottobar", "Ottobar")).toBe("Monster Madness");
    // A venue of no words cuts nothing, a comma's empty clause included.
    expect(withoutVenue("Swing Night, !", "!")).toBe("Swing Night, !");
    // Run 48: a venue inside its closing parenthetical goes with it whole when the rest of it is one bare word, else the
    // title stands; never a dangling "(Screening".
    const paren = JSON.parse(readFileSync("test/fixtures/bmoretgif/banner-parenthetical-run-48.json", "utf8")) as { listings: { title: string; venue: string; clean: string }[] };
    for (const l of paren.listings) expect(withoutVenue(l.title, l.venue), l.title).toBe(l.clean);
    expect(withoutVenue("Monster Madness (Live music and dancing at Ottobar)", "Ottobar")).toBe("Monster Madness (Live music and dancing at Ottobar)");
    expect(withoutVenue("(Screening at Ottobar)", "Ottobar")).toBe("(Screening at Ottobar)");
    expect(withoutVenue("Monster Madness (Screening at Ottobar) and more", "Ottobar")).toBe("Monster Madness (Screening at Ottobar) and more");
    expect(withoutVenue("Monster Madness (Screening at The Point)", "Ottobar")).toBe("Monster Madness (Screening at The Point)");
    // A parenthetical closed before its "at" is no matter: the tail cut as before.
    expect(withoutVenue("Monster Madness (21+) at Ottobar", "Ottobar")).toBe("Monster Madness (21+)");
    // The comma's clause is tried first; an " at " inside it does not stop the cut.
    expect(withoutVenue("Brunch at Noon, Ottobar", "Ottobar")).toBe("Brunch at Noon");
    // Run 30's BROS pair: a venue that is the company the other's title names, a word shared besides its name.
    const [orb, tabletopera] = ["Baltimore Rock Opera Society: The Orb of Pondering", "The Orb of Pondering: A BROS Tabletopera"];
    expect(presents("Baltimore Rock Opera Society", tabletopera, orb)).toBe(true);
    expect(presents("Zion Church", orb, tabletopera)).toBe(false);
    expect(presents("Baltimore Rock Opera Society", "Tabletop Night: A BROS Benefit", orb)).toBe(false);
    expect(presents("Baltimore Rock Opera Society", "Society Gala", orb)).toBe(false);
    expect(presents("Rock Opera", tabletopera, "Baltimore Rock Operatic: The Orb of Pondering")).toBe(false);
    expect(presents("Ottobar", "Punk Night", "Ottobar Punk Night")).toBe(true);
    expect(presents("Bar", "Punk Night", "Bar Punk Night")).toBe(false);
    expect(dayLabel(["2026-10-23", "2026-10-24", "2026-10-25"])).toBe("Fri (also Sat, Sun)");
  });

  it("cuts a page's category label, one before four or more different lines of its capture, and no name's colon", () => {
    // Run 37: SoBo Post's lines as its capture holds them; "Music:" before many shows, the rest before one line each.
    const sobo = [
      "THURSDAY, OCT. 29",
      "Music: Kendall Street Company with Mallow Hill, The 8×10, 10 E. Cross St. ⟦12⟧ Learn more. Doors at 7pm. $",
      "Varsity Football: DHHS Rams vs. Mervo, Latrobe Park, Banner Field. Digital Harbor High School home game. ⟦13⟧ Learn more. 3:45pm.",
      "Music: Labiahead (Radiohead tribute), The 8×10, 10 E. Cross St. ⟦12⟧ Learn more. Doors at 7pm. $",
      "Soccer: Baltimore City F.C. vs. Project 90 Gambeta, Latrobe Park, Banner Field. American Premier Soccer League game. ⟦17⟧ Learn more. 4:30pm.",
      "Music: Flamingosis, The 8×10, 10 E. Cross St. ⟦19⟧ Learn more. Doors at 7pm. $",
      "Music: Dan Deacon, The 8×10, 10 E. Cross St. ⟦12⟧ Learn more. Doors at 7pm. $",
      "Music: Dan Deacon, The 8×10, 10 E. Cross St. ⟦12⟧ Learn more. Doors at 7pm. $",
      "Book Club: Mad Mabel, Thrive Sanctuary, 1442 E Fort Ave. Book club gathering featuring Mad Mabel by Sally Hepworth. ⟦49⟧ Learn more. 7-8pm. $",
    ];
    const labels = pageLabels(sobo.join("\n"));
    expect([...labels]).toEqual(["Music"]);
    expect(withoutVenue(withoutLabel("Music: Flamingosis, The 8×10", labels), "The 8×10")).toBe("Flamingosis");
    expect(withoutLabel("Varsity Football: DHHS Rams vs. Mervo", labels)).toBe("Varsity Football: DHHS Rams vs. Mervo");
    // A line printed twice is one line: three shows and a repeat are not four.
    expect(pageLabels(sobo.filter((line) => !line.includes("Kendall")).join("\n")).size).toBe(0);
    // Nothing after it, or the label only inside: the title as given.
    expect(withoutLabel("Music:", labels)).toBe("Music:");
    expect(withoutLabel("Live Music: Flamingosis", labels)).toBe("Live Music: Flamingosis");
    // Visit Baltimore prints each title twice, and its times as "…ng: 11:30 PM"; BmoreArt has two artist talks.
    const visit = ["VR: Flight of the Mantas", "VR: Shark Dive", "ng: 11:30 PM", "ng: 09:00 PM", "Billy Strings: Fall 2026 Tour", "ng: 11:00 PM", "ng: 11:30 AM", "ng: 8:00 PM", "Billy Strings: Fall 2026 Tour", "Lucy Darling: As You Wish", "Lucy Darling: As You Wish"];
    expect(pageLabels(visit.join("\n")).size).toBe(0);
    expect(pageLabels(["⟦14⟧ Artist Talk: Howie Lee Weiss", "⟦16⟧ Artist Talk: Taína Cruz"].join("\n")).size).toBe(0);
    expect(pageLabels(["⟦14⟧ Artist Talk: Howie Lee Weiss", "⟦16⟧ Artist Talk: Taína Cruz"].join("\n"), 2)).toEqual(new Set(["Artist Talk"]));
  });

  it("gives each happening a stable id from its day and title, unique in the issue", () => {
    expect(
      happeningIds([
        { title: "Opening Night!", start: "2026-10-23T19:00" },
        { title: "Opening night", start: "2026-10-23T21:00" },
        { title: "Café concert", start: "2026-10-24T12:00" },
        { title: "???", start: "2026-10-25" },
      ]),
    ).toEqual(["2026-10-23-opening-night", "2026-10-23-opening-night-2", "2026-10-24-cafe-concert", "2026-10-25-happening"]);
  });
});

describe("an image's size", () => {
  it("is read from a PNG, a GIF, a JPEG and a WebP's first bytes, and is null for anything else", () => {
    const png = Buffer.alloc(24);
    png.writeUInt32BE(0x89504e47, 0);
    png.writeUInt32BE(0x0d0a1a0a, 4);
    png.write("IHDR", 12, "ascii");
    png.writeUInt32BE(1200, 16);
    png.writeUInt32BE(800, 20);
    expect(imageSize(png)).toEqual({ type: "png", width: 1200, height: 800 });

    const gif = Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x40, 0x01, 0xf0, 0x00]);
    expect(imageSize(gif)).toEqual({ type: "gif", width: 320, height: 240 });

    // SOI, an APP0 of 16 bytes, then SOF0 with height 600 and width 900.
    const jpeg = Buffer.concat([
      Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
      Buffer.alloc(14),
      Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, 0x02, 0x58, 0x03, 0x84, 0x03]),
      Buffer.alloc(8),
    ]);
    expect(imageSize(jpeg)).toEqual({ type: "jpeg", width: 900, height: 600 });

    const webp = Buffer.alloc(30);
    webp.write("RIFF", 0, "ascii");
    webp.write("WEBP", 8, "ascii");
    webp.write("VP8X", 12, "ascii");
    webp.writeUIntLE(1999, 24, 3);
    webp.writeUIntLE(1332, 27, 3);
    expect(imageSize(webp)).toEqual({ type: "webp", width: 2000, height: 1333 });

    expect(imageSize(Buffer.from("<svg></svg>"))).toBeNull();
    expect(imageSize(Buffer.from([0xff, 0xd8]))).toBeNull();
  });
});

describe("the issue file", () => {
  it("round-trips, and images go under the weekend's folder by happening id", () => {
    const dir = mkdtempSync(join(tmpdir(), "bmoretgif-issue-"));
    try {
      const files = new BmoretgifFiles(dir);
      const issue: Issue = { weekend: { fri: "2026-10-23", sat: "2026-10-24", sun: "2026-10-25" }, assembledAt: "2026-10-23T08:30:00.000Z", sources: [{ id: "bmoreart", label: "BmoreArt", url: "https://bmoreart.test/events", state: "ok" }], happenings: [] };
      files.writeIssue("2026-10-23", issue);
      expect(files.readIssue("2026-10-23")).toEqual(issue);
      expect(files.imagePath("2026-10-23", "2026-10-23-opening-night")).toBe(join(dir, "2026-10-23", "images", "2026-10-23-opening-night.jpg"));
      expect(() => files.imagePath("2026-10-23", "../escape")).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/** Plan 70d0de9: the curator rank, settling curators' differing starts for a one-time happening. */
describe("the curator rank", () => {
  const WEEKEND = { fri: "2026-10-30", sat: "2026-10-31", sun: "2026-11-01" };
  // The Meander pair: Baltimore Beat's line ("2 p.m. to 4 p.m."), and another curator's 3 PM.
  const beat = { source: "baltimorebeat", label: "Baltimore Beat", listing: { start: "2026-11-01T14:00", occurs: "once" } };
  const visit = { source: "baltimoreorg", label: "Visit Baltimore", listing: { start: "2026-11-01T15:00", occurs: "once" } };

  it("takes the highest-ranked curator's start, the others kept as what it was taken over", () => {
    expect(rankedStart([visit, beat], ["baltimorebeat", "baltimoreorg"], WEEKEND)).toEqual({ taken: { source: "baltimorebeat", label: "Baltimore Beat", start: "2026-11-01T14:00" }, over: [{ source: "baltimoreorg", label: "Visit Baltimore", start: "2026-11-01T15:00" }] });
    expect(rankedStart([beat, visit], ["baltimoreorg", "baltimorebeat"], WEEKEND)!.taken.source).toBe("baltimoreorg");
    // A curator not in the order ranks after those in it; none in it, the order given.
    expect(rankedStart([visit, beat], ["baltimorebeat"], WEEKEND)!.taken.source).toBe("baltimorebeat");
    expect(rankedStart([visit, beat], [], WEEKEND)!.taken.source).toBe("baltimoreorg");
    expect(rankedWords(rankedStart([visit, beat], ["baltimorebeat"], WEEKEND)!)).toBe("Baltimore Beat's 2 PM taken over Visit Baltimore's 3 PM");
  });

  it("settles nothing where the curators agree, one gives several starts, fewer than two give one, or it is not one-time", () => {
    expect(rankedStart([beat, { ...visit, listing: { ...visit.listing, start: beat.listing.start } }], [], WEEKEND)).toBeNull();
    expect(rankedStart([beat, { ...visit, listing: { start: "2026-10-31T15:00", weekendStarts: ["2026-10-31T15:00", "2026-11-01T15:00"] } }], [], WEEKEND)).toBeNull();
    expect(rankedStart([beat, { ...visit, listing: { start: "2026-11-01" } }], [], WEEKEND)).toBeNull();
    expect(rankedStart([beat, { ...visit, listing: { start: "2026-11-08T15:00" } }], [], WEEKEND)).toBeNull();
    expect(rankedStart([beat, { ...visit, listing: { start: "2026-11-01T15:00", occurs: "performances" } }], [], WEEKEND)).toBeNull();
    // A day apart: said with its days.
    expect(rankedWords(rankedStart([beat, { ...visit, listing: { start: "2026-10-31T15:00" } }], [], WEEKEND)!)).toBe("Baltimore Beat's Sun 2 PM taken over Visit Baltimore's Sat 3 PM");
    expect([clockWords("2026-11-01T12:00"), clockWords("2026-11-01T09:30"), clockWords("2026-11-01T00:00", true), clockWords("2026-11-01")]).toEqual(["noon", "9:30 AM", "Sun midnight", "Sun"]);
  });
});

/** 36ba15a, 1754ab2, 0e4bfbe: a happening's own words' doors and show times, as the four cards' pages and posters write them. */
describe("doors and show", () => {
  it("reads each card's words: the show's time, every distinct one, and the first doors time", () => {
    expect(doorsAndShow(["Friday, November 6 / Doors 7:00 PM | Show 7:30 PM / The Hargrove"])).toEqual({ doors: "19:00", shows: ["19:30"] });
    expect(doorsAndShow(["7:00 PM. Doors Open: 7:00 PM. Doors at 7pm, show at 8pm."])).toEqual({ doors: "19:00", shows: ["20:00"] });
    expect(doorsAndShow(["Doors 6:30 pm // Show 7:30 pm"])).toEqual({ doors: "18:30", shows: ["19:30"] });
    expect(doorsAndShow(["NOVEMBER 6TH / MUSIC @ 7PM"], )).toEqual({ doors: null, shows: ["19:00"] });
    expect(doorsAndShow(["DOORS 630PM, 06:30-11:00 PM"])).toEqual({ doors: "18:30", shows: [] });
    expect(doorsAndShow(["The show starts at 8 p.m. sharp"])).toEqual({ doors: null, shows: ["20:00"] });
    // Across texts: the page's doors, the poster's show.
    expect(doorsAndShow(["Doors at 6:30 p.m.", "Show 7:30 PM"])).toEqual({ doors: "18:30", shows: ["19:30"] });
    expect(doorsAndShow(["Show 7 PM, second show 9:30 PM"]).shows).toEqual(["19:00", "21:30"]);
    // None: a bare hour, a showroom's hours, a 13 o'clock.
    expect(doorsAndShow(["doors at 7", "Showroom open 10am", "show 13 pm"])).toEqual({ doors: null, shows: [] });
    expect(doorsAndShow(["Show 12 pm, doors 11:30 am"])).toEqual({ doors: "11:30", shows: ["12:00"] });
    // The first doors time stated, as its own page states it first.
    expect(doorsAndShow(["Doors 6:30 pm", "doors at 7pm"]).doors).toBe("18:30");
  });

  /** Run 56's Cold Vein: "7 doors 8 show" on its own page, the check's "show starts at 8" never applied. */
  it("reads bare hours when the same words give their half of the day", () => {
    const coldVein = "Cold Vein / Beast from the East / Polluted Tongue / Tugboat 07 Nov | $10 NOTALOF - ALL AGES 7:00 pm | HARDCORE AND HEAVY VIBES Cold Vein / Beast from the East / Polluted Tongue / Tugboat | 7 doors 8 show | $10 notaflof | [hardcore / heavy ]";
    expect(doorsAndShow([coldVein])).toEqual({ doors: "19:00", shows: ["20:00"] });
    expect(doorsAndShow(["7:30 pm | 7:30 doors / 8:15 show"])).toEqual({ doors: "19:30", shows: ["20:15"] });
    expect(doorsAndShow(["11 am brunch; 11 doors, 11:30 music"])).toEqual({ doors: "11:00", shows: ["11:30"] });
    // Nothing of that hour stated, or a show not after its doors: none.
    expect(doorsAndShow(["8:00 pm | 7 doors 8 show"])).toEqual({ doors: null, shows: [] });
    expect(doorsAndShow(["7:00 pm | 7 doors 7 show"])).toEqual({ doors: null, shows: [] });
    expect(doorsAndShow(["7:00 pm | 7 doors 13 show"])).toEqual({ doors: null, shows: [] });
    // Run 55's Miss Malaria: a bare show hour after doors stated so, in their half of the day, when later.
    expect(doorsAndShow(["SUN 11.08 – Miss Malaria", "Doors at 7pm Music 8:00, $10 ss [NOISE]"])).toEqual({ doors: "19:00", shows: ["20:00"] });
    expect(doorsAndShow(["Doors 10:30 am, show 11"])).toEqual({ doors: "10:30", shows: ["11:00"] });
    expect(doorsAndShow(["Doors at 7pm Music 8:30"])).toEqual({ doors: "19:00", shows: ["20:30"] });
    expect(doorsAndShow(["Doors at 7pm. Music 6:30"])).toEqual({ doors: "19:00", shows: [] });
    expect(doorsAndShow(["Doors at 7pm. Show 2 of 3: 9"])).toEqual({ doors: "19:00", shows: [] });
    // A stated show time stands alone; a bare one beside it is not read.
    expect(doorsAndShow(["Doors 7pm, show 8pm, music 9"])).toEqual({ doors: "19:00", shows: ["20:00"] });
  });
});

/** d5003cb: one day stated with its time range, as the candle workshop's page wrote it. */
describe("a stated day's range", () => {
  it("gives the range's end for that day, whatever the date's spelling", () => {
    expect(statedDayRange(["Candle Making: November 8, 2026, 3-6pm"], "2026-11-08")).toBe("18:00");
    expect(statedDayRange(["Sun, Nov 8 · 3:00 PM – 6:30 PM"], "2026-11-08")).toBe("18:30");
    expect(statedDayRange(["Saturday, Nov. 7th 10am to 2pm"], "2026-11-07")).toBe("14:00");
    // Another day, no range, a bare hour, or a 13 o'clock: none.
    expect(statedDayRange(["November 9, 2026, 3-6pm"], "2026-11-08")).toBeNull();
    expect(statedDayRange(["November 8, 2026 at 3pm"], "2026-11-08")).toBeNull();
    expect(statedDayRange(["Sundays through November 15"], "2026-11-08")).toBeNull();
    expect(statedDayRange(["November 8: 3-13pm"], "2026-11-08")).toBeNull();
    expect(statedDayRange(["Nov 18, 3-6pm"], "2026-11-08")).toBeNull();
    expect(statedDayRange(["Nov 18, 3-6pm"], "2026-11-01")).toBeNull();
    expect(statedDayRange(["Saturday, Nov 7, 9-11am"], "2026-11-07")).toBe("11:00");
    // Two days stated before the range: no single day.
    expect(statedDayRange(["November 8 and November 15, 3-6pm"], "2026-11-08")).toBeNull();
  });
});
