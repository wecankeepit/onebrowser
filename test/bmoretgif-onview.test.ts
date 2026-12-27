/**
 * An exhibition's on-view span (the manager's card from the owner's read of the 30 October issue): read from the
 * words beside "on view" alone, its first and last days, and past its launch weekend once it began before Friday.
 * The fixture is run 38's Jones Falls 2076 page at The Peale, cut by hand, the city's name in it said as "the city's"
 * for the fixture guard.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { exhibitionEvents, namesExhibition, onViewSpan, openedBefore } from "../src/bmoretgif/onview.ts";

const WEEKEND_38 = { fri: "2026-10-30", sat: "2026-10-31", sun: "2026-11-01" };
const JONES_FALLS = readFileSync("test/fixtures/bmoretgif/jones-falls-run-38.txt", "utf8");
/** The same page with a Curator’s Talk on Sunday added by hand to its list of events, and labelled so. */
const JONES_FALLS_ADDED = readFileSync("test/fixtures/bmoretgif/jones-falls-run-38-weekend-event-added.txt", "utf8");

describe("an exhibition's span on view", () => {
  it("reads run 38's Jones Falls page: on view since October 15, so past its launch weekend", () => {
    const span = onViewSpan(JONES_FALLS, WEEKEND_38)!;
    expect(span).toEqual({ start: "2026-10-15", end: "2026-11-22", words: "On View October 15 – November 22, 2026" });
    expect(openedBefore(span, WEEKEND_38)).toBe(true);
  });

  it("reads a curator's words, a one-month span, abbreviations and a span from and to", () => {
    // MONO Practice's closing, in BmoreArt's words.
    expect(onViewSpan("a two-person exhibition. On view October 3–31, 2026. For more information, visit monopractice.com.", WEEKEND_38)).toMatchObject({ start: "2026-10-03", end: "2026-10-31" });
    expect(onViewSpan("On view: Sept. 12th - Nov. 1", WEEKEND_38)).toMatchObject({ start: "2026-09-12", end: "2026-11-01" });
    expect(onViewSpan("The show will be on display from October 30 to December 12.", WEEKEND_38)).toMatchObject({ start: "2026-10-30", end: "2026-12-12" });
    expect(onViewSpan("Exhibition dates: November 20, 2026 through January 10, 2027", WEEKEND_38)).toMatchObject({ start: "2026-11-20", end: "2027-01-10" });
    // The year given is the end's: begun the year before.
    expect(onViewSpan("On view December 5 – February 28, 2027", { fri: "2027-01-08", sat: "2027-01-09", sun: "2027-01-10" })).toMatchObject({ start: "2026-12-05", end: "2027-02-28" });
    // No year: the weekend's, or the year before for one that would begin months after it.
    expect(onViewSpan("On view November 15 – February 1", { fri: "2027-01-08", sat: "2027-01-09", sun: "2027-01-10" })).toMatchObject({ start: "2026-11-15", end: "2027-02-01" });
  });

  it("says nothing of a span without on-view words, without a first day, or not a real date", () => {
    // Red Giant's launch: its dates, but not said to be on view.
    expect(onViewSpan("Main space, October 30 through December 12 Kyle Kogut, Signs & Wonders", WEEKEND_38)).toBeNull();
    expect(onViewSpan("On view through November 22, 2026", WEEKEND_38)).toBeNull();
    expect(onViewSpan("Opening Reception: October 15, 2026, 5-7 PM", WEEKEND_38)).toBeNull();
    expect(onViewSpan("On view February 30 – March 4, 2026", WEEKEND_38)).toBeNull();
  });

  it("is past its launch weekend only when it began before Friday and is still on view", () => {
    const span = (start: string, end: string) => ({ start, end, words: "" });
    expect(openedBefore(span("2026-10-29", "2026-11-22"), WEEKEND_38)).toBe(true);
    expect(openedBefore(span("2026-10-03", "2026-10-30"), WEEKEND_38)).toBe(true);
    // Its launch weekend: opening Friday or Sunday.
    expect(openedBefore(span("2026-10-30", "2026-12-12"), WEEKEND_38)).toBe(false);
    expect(openedBefore(span("2026-11-01", "2026-12-12"), WEEKEND_38)).toBe(false);
    // Over before the weekend: a span of something else.
    expect(openedBefore(span("2026-09-01", "2026-10-29"), WEEKEND_38)).toBe(false);
  });
});

describe("an exhibition's own dated events", () => {
  it("reads none on the weekend from run 38's Peale page: its reception and roundtable were October 15 and 22", () => {
    expect(exhibitionEvents(JONES_FALLS, WEEKEND_38)).toEqual([]);
    // Both are read, given three days that hold them (a Thursday each, so never a weekend's).
    expect(exhibitionEvents(JONES_FALLS, { fri: "2026-10-15", sat: "2026-10-16", sun: "2026-10-17" })).toEqual([
      { name: "Opening Reception", start: "2026-10-15T17:00", end: "2026-10-15T19:00", words: "Opening Reception: October 15, 2026, 5-7 PM | RSVP" },
    ]);
    expect(exhibitionEvents(JONES_FALLS, { fri: "2026-10-22", sat: "2026-10-23", sun: "2026-10-24" })).toEqual([
      { name: "Artist Roundtable", start: "2026-10-22T17:00", end: "2026-10-22T18:30", words: "Artist Roundtable: October 22, 2026, 5-6:30 PM | RSVP" },
    ]);
  });

  it("reads the event added by hand to the Peale's list on Sunday, at its time", () => {
    expect(exhibitionEvents(JONES_FALLS_ADDED, WEEKEND_38)).toEqual([
      { name: "Curator’s Talk", start: "2026-11-01T14:00", end: "2026-11-01T15:00", words: "Curator’s Talk: November 1, 2026, 2-3 PM | RSVP" },
    ]);
  });

  it("names an event by the words after its clock, keeps a morning start, and never reads opening hours or a date without a clock", () => {
    expect(exhibitionEvents("Saturday, October 31, 2 p.m.: Gallery talk with the curator", WEEKEND_38)).toMatchObject([{ name: "Gallery talk with the curator", start: "2026-10-31T14:00", end: null }]);
    expect(exhibitionEvents("Family Workshop — Oct. 31, 11-2 PM", WEEKEND_38)).toMatchObject([{ name: "Family Workshop", start: "2026-10-31T11:00", end: "2026-10-31T14:00" }]);
    expect(exhibitionEvents("Gallery hours: Saturday, October 31, 10 AM–4 PM", WEEKEND_38)).toEqual([]);
    expect(exhibitionEvents("Opening hours: Saturday, October 31, 10 AM–4 PM", WEEKEND_38)).toEqual([]);
    expect(exhibitionEvents("Saturday, October 31, 10 AM–4 PM", WEEKEND_38)).toEqual([]);
    expect(exhibitionEvents("Closing reception October 31, 2026", WEEKEND_38)).toEqual([]);
    // Run 38's material: a name holding another date or a clock is a run of a page's words.
    expect(exhibitionEvents("Nov 5 Ladies' Night! (+Cast Conversation) Thursday, November 5 Sunday, November 1, 2 PM", WEEKEND_38)).toEqual([]);
    expect(exhibitionEvents("6:00 pm - 10:00 pm Bmore Horror Presents Halloween Costume & Dance Party | Saturday, October 31, 6 PM", WEEKEND_38)).toEqual([]);
    // A paragraph before a date is no event's name.
    expect(exhibitionEvents("The artists spoke at length about the river in a talk last spring, and they will be back again on Saturday, October 31, 2 PM", WEEKEND_38)).toEqual([]);
  });
});

describe("an exhibition's events on its sponsor's list of what is on", () => {
  const WHATS_ON = readFileSync("test/fixtures/bmoretgif/peale-whats-on-run-39.txt", "utf8");

  it("reads the Peale's What's On: Sunday's charrette at 1 p.m., not the reading that names no event, not Thursday's talk", () => {
    expect(exhibitionEvents(WHATS_ON, WEEKEND_38)).toEqual([
      { name: "Jones Falls 2076 Fufivona Design Charette", start: "2026-11-01T13:00", end: null, words: "Nov 1 Jones Falls 2076 Fufivona Design Charette 1:00 pm" },
    ]);
    // Its date, name and clock on three lines, as a page's list may give them, a link's mark before its name.
    expect(exhibitionEvents("Nov 1\n⟦4⟧Jones Falls 2076 Fufivona Design Charette\n1:00 pm\nDetails", WEEKEND_38)).toMatchObject([{ start: "2026-11-01T13:00" }]);
    // A name never runs over another date.
    expect(exhibitionEvents("Oct 29 Off The Page Nov 1 talk 2:00 pm", WEEKEND_38)).toMatchObject([{ name: "talk", start: "2026-11-01T14:00" }]);
  });

  it("takes an event a site lists for the exhibition's only when it names it", () => {
    expect(namesExhibition("Jones Falls 2076 Fufivona Design Charette", "Jones Falls 2076 Exhibition")).toBe(true);
    expect(namesExhibition("Off The Page Artist Discussion", "Jones Falls 2076 Exhibition")).toBe(false);
    expect(namesExhibition("Gallery Talk", "The Exhibition")).toBe(false);
    // One word of three is not its name.
    expect(namesExhibition("Falls Festival Talk", "Jones Falls 2076 Exhibition")).toBe(false);
  });
});
