/**
 * Plan b3f2695, the second ruling: a happening's occurrences from its own
 * pages. Pinned: a declared date with an offset made local wall time, one
 * without taken as written; only the page's events named for the happening
 * (or its only one); an end kept only when it ends that occurrence; the
 * model's answer held to real dates and clocks; the weekend's occurrences.
 */
import { describe, expect, it } from "vitest";
import { eventOccurrences, localWhen, occurrencesPrompt, validateOccurrences, weekendOccurrences } from "../src/bmoretgif/occurrences.ts";

const WEEKEND = { fri: "2026-10-23", sat: "2026-10-24", sun: "2026-10-25" };
const TZ = "America/New_York";
const ev = (name: string | null, startDate: string, endDate: string | null = null) => ({ name, startDate, endDate, venue: null, address: null, offers: [], url: null });

describe("a declared date", () => {
  it("is local wall time: an offset converted, none taken as written, a day kept as a day", () => {
    expect(localWhen("2026-10-23T23:00:00Z", TZ)).toBe("2026-10-23T19:00");
    expect(localWhen("2026-10-23T19:00:00-04:00", TZ)).toBe("2026-10-23T19:00");
    expect(localWhen("2026-11-07T20:00:00-0500", TZ)).toBe("2026-11-07T20:00");
    expect(localWhen("2026-10-23T19:30", TZ)).toBe("2026-10-23T19:30");
    expect(localWhen("2026-10-23 19:30:00", TZ)).toBe("2026-10-23T19:30");
    expect(localWhen("2026-10-23", TZ)).toBe("2026-10-23");
    expect(localWhen("2026-02-30T19:00", TZ)).toBeNull();
    expect(localWhen("Friday", TZ)).toBeNull();
  });
});

describe("the page's events", () => {
  it("are this happening's when named for it, by the shorter name's words, or the page's only one", () => {
    const events = [
      ev("Photograph 51", "2026-10-23T19:00:00-04:00", "2026-10-23T21:00:00-04:00"),
      ev("Photograph 51", "2026-10-25T15:00:00-04:00", "2026-10-27T15:00:00-04:00"),
      ev("Season subscription gala", "2026-10-24T18:00:00-04:00"),
      ev("Photograph 51", "2026-10-25T15:00:00-04:00"),
    ];
    expect(eventOccurrences(events, "“Photograph 51” by Anna Ziegler", TZ)).toEqual([
      { start: "2026-10-23T19:00", end: "2026-10-23T21:00" },
      // An end on another day ends no single occurrence.
      { start: "2026-10-25T15:00", end: null },
    ]);
    expect(eventOccurrences([ev(null, "2026-10-24T20:00")], "Anything", TZ)).toEqual([{ start: "2026-10-24T20:00", end: null }]);
    expect(eventOccurrences([ev(null, "2026-10-24T20:00"), ev(null, "2026-10-25T20:00")], "Anything", TZ)).toEqual([]);
  });
});

describe("the model's reading", () => {
  it("is held to real dates and clocks, each once; an end only after its start", () => {
    expect(
      validateOccurrences({
        occurrences: [
          { date: "2026-10-24", start: "19:00", end: "21:00" },
          { date: "2026-10-24", start: "19:00" },
          { date: "2026-10-23", start: "7pm" },
          { date: "2026-10-25", start: "15:00", end: "14:00" },
          { date: "2026-13-01", start: "10:00" },
          "nonsense",
        ],
      }),
    ).toEqual([
      { start: "2026-10-23", end: null },
      // Said twice: the first, with its end.
      { start: "2026-10-24T19:00", end: "2026-10-24T21:00" },
      { start: "2026-10-25T15:00", end: null },
    ]);
    expect(validateOccurrences(null)).toEqual([]);
    expect(occurrencesPrompt("The Choir", "The Choir sings ⟦3⟧ Friday", WEEKEND).user).toBe("Happening: The Choir\n\nThe Choir sings Friday");
  });

  it("keeps the weekend's for the label", () => {
    expect(weekendOccurrences([{ start: "2026-10-22T19:00", end: null }, { start: "2026-10-23T19:00", end: null }, { start: "2026-10-26T11:00", end: null }], WEEKEND)).toEqual([{ start: "2026-10-23T19:00", end: null }]);
  });
});
