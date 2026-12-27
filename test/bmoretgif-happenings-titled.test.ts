/**
 * The registry's looser title fetch (30 October 2026): a caller's own key,
 * titleKey's words joined by "%", asked LIKE against the lowered title, for
 * worker two's history by title. Run 43's "Swing Night." beside last week's
 * "Swing Night".
 */
import { describe, expect, it } from "vitest";
import { Store } from "../src/store/index.ts";

const row = (title: string, last_seen: string) => ({
  sponsor_host: "tumblr.com",
  title,
  first_seen: "2026-10-16",
  last_seen,
  kind: "one-weekend" as const,
  primary_url: null,
  ticket_url: null,
  youtube_url: null,
  place_id: null,
  decided_by: "collation" as const,
  notes: null,
});

describe("bmoretgifHappeningsTitledLike", () => {
  it("matches a title by its words whatever its case and stops, the most recently seen first", () => {
    const store = new Store(":memory:");
    const older = store.addBmoretgifHappening(row("Swing Night.", "2026-10-23"));
    const newer = store.addBmoretgifHappening(row("SWING night", "2026-10-30"));
    store.addBmoretgifHappening(row("Bike Party", "2026-10-30"));
    expect(store.bmoretgifHappeningsTitledLike("%swing%night%").map((h) => [h.id, h.title])).toEqual([
      [newer, "SWING night"],
      [older, "Swing Night."],
    ]);
    expect(store.bmoretgifHappeningsTitledLike("%bike%party%").map((h) => h.title)).toEqual(["Bike Party"]);
    expect(store.bmoretgifHappeningsTitledLike("%swing%party%")).toEqual([]);
  });
});
