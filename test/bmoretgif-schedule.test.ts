/**
 * An organiser's list (the manager's ruling on run 38's Peace Vigil, part 2): Homewood Friends' events page, its
 * "Regularly Scheduled" table cut by hand to a cell a line, says how often each thing it holds is held.
 */
import { describe, expect, it } from "vitest";
import { scheduledRow, titledOnList } from "../src/bmoretgif/schedule.ts";
import { absent, held } from "./docs-here.ts";

const HOMEWOOD = JSON.parse(held("test/fixtures/bmoretgif/homewood-events-run-38.json", '{"text":""}')) as { text: string; finalUrl: string };

describe.skipIf(absent("test/fixtures/bmoretgif/homewood-events-run-38.json"))("an organiser's schedule", () => {
  it("reads the Peace Vigil's row under Fridays, and the weekly and monthly rows by their day's cell", () => {
    expect(scheduledRow(HOMEWOOD.text, "Peace Vigil")).toEqual({ words: "Fridays 5:30 – 6:30 PM Peace Vigil: No War on Iran", weekdays: [5], monthly: false });
    expect(scheduledRow(HOMEWOOD.text, "Experiment with Light")).toEqual({ words: "Every Thursday 7-8:30 PM Experiment with Light", weekdays: [4], monthly: false });
    // Not "Simple Meeting for Worship" by its small words: its own row, the first Sunday of each month.
    expect(scheduledRow(HOMEWOOD.text, "Meeting for Business")).toEqual({ words: "1st Sundays 12:30 PM Meeting for Business", weekdays: [0], monthly: true });
  });

  it("says nothing of a dated upcoming row, or of a happening the page does not name", () => {
    expect(scheduledRow(HOMEWOOD.text, "Quaker Foundations")).toBeNull();
    expect(scheduledRow(HOMEWOOD.text, "Electrify Your Home")).toBeNull();
    expect(scheduledRow(HOMEWOOD.text, "Halloween Party")).toBeNull();
  });

  it("reads a recurring day in a sentence about it, and every day of a list", () => {
    // The organiser's own post (homewoodfriends.org, 26 March): "a peace vigil on Friday evenings, from 5:30-6:30 PM".
    expect(scheduledRow("Homewood Friends decided to start a peace vigil on Friday evenings, from 5:30-6:30 PM.", "Peace Vigil")).toMatchObject({ weekdays: [5], monthly: false });
    expect(scheduledRow("Open dances every Monday and every Friday: Swing Night", "Swing Night")).toMatchObject({ weekdays: [1, 5] });
    // A paragraph is not a row.
    expect(scheduledRow(`${"A long account of the meeting's history and its many vigils over the years. ".repeat(3)}Every Friday a Peace Vigil.`, "Peace Vigil")).toBeNull();
  });

  it("names the list's link whose words are the title, never the list itself nor a link that only contains them", () => {
    const links = [
      { n: 1, url: "https://homewoodfriends.test/events-announcements/", text: "Peace Vigil" },
      { n: 2, url: "https://homewoodfriends.test/2026/03/26/no-war-on-iran-weekly-peace-vigil/", text: "Peace Vigil" },
      { n: 3, url: "https://homewoodfriends.test/calendar/", text: "Building Calendar" },
    ];
    expect(titledOnList(links, "https://homewoodfriends.test/events-announcements/", "Peace Vigil")).toBe("https://homewoodfriends.test/2026/03/26/no-war-on-iran-weekly-peace-vigil/");
    expect(titledOnList(links, "https://homewoodfriends.test/events-announcements/", "Calendar")).toBeNull();
  });
});
