/**
 * Card OD1 (24 December 2026): where the owner arranges a page's sources and this machine does not hold the page's job, one plain sentence says so. Words only;
 * the order's route, restore and travel are not touched. Unknown says nothing. Fixtures use example machine names.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { jobOfPage, NOTE_FRESH_MS, orderNote } from "../src/ui/order-note.js";

const NOW = Date.parse("2026-12-24T14:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();
const holds = (over: Record<string, unknown> = {}, top: Record<string, unknown> = {}) => ({
  enabled: true,
  node: "mini",
  identities: {
    "job-front-page": { held: false, usable: false, holdsDocument: false, goingOnAlone: false, holder: "linuxbox", holdUntil: iso(NOW + 5 * 60_000), lastReadAgeMs: 30_000, ...over },
  },
  ...top,
});

describe("the sentence under the order of a page's sources", () => {
  it("says the page is made on the other machine, by its plain name", () => {
    expect(orderNote(holds(), "front-page", NOW)).toBe("The page is made on linuxbox now; an order changed here is replaced when this machine takes over.");
  });

  it("names the job of a page: the front page's is front-page, another's its own id", () => {
    expect(jobOfPage("front")).toBe("front-page");
    expect(jobOfPage("localnews")).toBe("localnews");
    const other = { ...holds(), identities: { "job-localnews": holds().identities["job-front-page"] } };
    expect(orderNote(other, "localnews", NOW)).toContain("linuxbox");
    expect(orderNote(other, "front-page", NOW)).toBeNull();
  });

  it("says nothing where this machine holds it, goes on alone with it, or the document names this machine", () => {
    expect(orderNote(holds({ held: true, usable: true, holdsDocument: true, holder: "mini" }), "front-page", NOW)).toBeNull();
    expect(orderNote(holds({ held: true }), "front-page", NOW)).toBeNull();
    expect(orderNote(holds({ holdsDocument: true }), "front-page", NOW)).toBeNull();
    expect(orderNote(holds({ goingOnAlone: true }), "front-page", NOW)).toBeNull();
    expect(orderNote(holds({ holder: "mini" }), "front-page", NOW)).toBeNull();
  });

  it("says nothing where the state is unknown: no holds, no such identity, no holder, a hold that has run out, a read that is old or missing", () => {
    expect(orderNote(null, "front-page", NOW)).toBeNull();
    expect(orderNote({ enabled: false }, "front-page", NOW)).toBeNull();
    expect(orderNote(holds({}, { identities: {} }), "front-page", NOW)).toBeNull();
    expect(orderNote(holds({ holder: null }), "front-page", NOW)).toBeNull();
    expect(orderNote(holds({ holdUntil: iso(NOW - 1) }), "front-page", NOW)).toBeNull();
    expect(orderNote(holds({ holdUntil: null }), "front-page", NOW)).toBeNull();
    expect(orderNote(holds({ lastReadAgeMs: NOTE_FRESH_MS + 1 }), "front-page", NOW)).toBeNull();
    expect(orderNote(holds({ lastReadAgeMs: null }), "front-page", NOW)).toBeNull();
    expect(orderNote(holds({}, { node: undefined }), "front-page", NOW)).toBeNull();
    expect(orderNote("nonsense", "front-page", NOW)).toBeNull();
  });

  it("never puts an address in the words: a holder that is not a plain name says nothing", () => {
    for (const holder of ["https://linuxbox.example.test/ui/", "100.64.0.9:7700", "", "a".repeat(80)]) expect(orderNote(holds({ holder }), "front-page", NOW)).toBeNull();
  });

  it("is in the page: a line under the order, hidden until said, and the script that asks /api/holds", () => {
    const html = readFileSync(join(import.meta.dirname, "../src/ui/front.html"), "utf8");
    expect(html).toContain('id="stack-note" hidden');
    expect(html).toContain("./order-note.js");
    const js = readFileSync(join(import.meta.dirname, "../src/ui/order-note.js"), "utf8");
    expect(js).toContain("/api/holds");
    // Words only: the route that saves the order is not touched here.
    expect(js).not.toMatch(/\/order|"PUT"/);
  });
});
