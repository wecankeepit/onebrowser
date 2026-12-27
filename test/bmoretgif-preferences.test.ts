import { describe, expect, it } from "vitest";
import { cropOf, type Facts, hostOf, inside, matches, mergeOf, preferenceValueError, sectionOf, underHost } from "../src/bmoretgif/preferences.ts";
import type { BmoretgifPreference } from "../src/store/index.ts";

const pref = (over: Partial<BmoretgifPreference>): BmoretgifPreference => ({ id: 1, key_kind: "sponsor_host", key: "metrobmore.com", rule: "never-primary", value: null, edit_id: 1, at: "x", retired_at: null, ...over });
const FACTS: Facts = { hosts: ["tickets.metrobmore.com", "gallery.test"], venues: ["The Ottobar", null], curators: ["beat"], happenings: [12, 40] };

describe("a standing preference, matched to a happening (plan 589b9a4, item 7)", () => {
  it("matches a host and the hosts under it, never a host that merely ends the same", () => {
    expect(hostOf("https://www.Metrobmore.com/events")).toBe("metrobmore.com");
    expect(hostOf("not a url")).toBeNull();
    expect(underHost("tickets.metrobmore.com", "www.metrobmore.com")).toBe(true);
    expect(underHost("notmetrobmore.com", "metrobmore.com")).toBe(false);
    expect(matches(pref({}), FACTS)).toBe(true);
    expect(matches(pref({ key: "bmore.com" }), FACTS)).toBe(false);
  });

  it("matches a curator by id, a venue by its key, and a happening by its registry row", () => {
    expect(matches(pref({ key_kind: "curator", key: "beat" }), FACTS)).toBe(true);
    expect(matches(pref({ key_kind: "curator", key: "banner" }), FACTS)).toBe(false);
    expect(matches(pref({ key_kind: "venue", key: "the ottobar" }), FACTS)).toBe(true);
    expect(matches(pref({ key_kind: "venue", key: "" }), { ...FACTS, venues: [null] })).toBe(false);
    expect(matches(pref({ key_kind: "happening", key: "40" }), FACTS)).toBe(true);
    expect(matches(pref({ key_kind: "happening", key: "4" }), FACTS)).toBe(false);
  });

  it("reads each rule's value, and none that is not one", () => {
    expect(cropOf(pref({ rule: "crop", value: { x: 0, y: 0, w: 1, h: 0.8 } }))).toEqual({ x: 0, y: 0, w: 1, h: 0.8 });
    for (const value of [null, { x: 0, y: 0, w: 1 }, { x: 0, y: 0.5, w: 1, h: 0.8 }, { x: 0, y: 0, w: 0.05, h: 1 }, { x: -0.1, y: 0, w: 1, h: 1 }]) expect(cropOf(pref({ rule: "crop", value }))).toBeNull();
    expect(sectionOf(pref({ rule: "section", value: "sold-out" }))).toBe("sold-out");
    expect(sectionOf(pref({ rule: "section", value: "elsewhere" }))).toBeNull();
    expect(mergeOf(pref({ rule: "merge-with", value: 12 }))).toBe(12);
    for (const value of ["12", 0, 1.5, null]) expect(mergeOf(pref({ rule: "merge-with", value }))).toBeNull();
  });

  it("puts a crop inside another, as fractions of the whole", () => {
    expect(inside({ x: 0, y: 0, w: 1, h: 0.8 }, { x: 0.1, y: 0.25, w: 0.5, h: 0.5 })).toEqual({ x: 0.1, y: 0.2, w: 0.5, h: 0.4 });
  });

  it("says why a rule's value is not one, for the route's 400", () => {
    expect(preferenceValueError("crop", { x: 0, y: 0, w: 1, h: 0.8 })).toBeNull();
    expect(preferenceValueError("crop", { x: 0, y: 0.5, w: 1, h: 0.8 })).toMatch(/^"remember.value" must be the part kept/);
    expect(preferenceValueError("section", "multi-weekend")).toBeNull();
    // Moved to standing, always (030a00d (g)): a section's move, not a card's section.
    expect(preferenceValueError("section", "standing")).toBeNull();
    expect(sectionOf({ rule: "section", value: "standing" } as never)).toBeNull();
    expect(preferenceValueError("section", "later")).toBe('"remember.value" must be one of one-weekend, multi-weekend, sold-out, standing');
    expect(preferenceValueError("merge-with", 7)).toBeNull();
    expect(preferenceValueError("merge-with", "7")).toMatch(/registry id/);
    expect(preferenceValueError("exclude", undefined)).toBeNull();
    expect(preferenceValueError("never-primary", null)).toBeNull();
    expect(preferenceValueError("exclude", 3)).toBe('"remember.value" is not taken by exclude');
  });
});
