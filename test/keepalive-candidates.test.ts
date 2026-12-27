/**
 * When a keep-alive records `keepalive.candidates` (card y3, plan 869727b): while uncalibrated, and while the profile has
 * no `signed_in_when`. aeon and substack are calibrated by a `signed_out_when` alone; their keep-alives answered "signed
 * in" from an absence, which never verifies, and recorded nothing a marker could be chosen from.
 */
import { describe, expect, it } from "vitest";
import { recordsCandidates } from "../src/keepalive/index.ts";

describe("a keep-alive's marker candidates", () => {
  it("are recorded while the profile is uncalibrated", () => {
    expect(recordsCandidates({ calibrated: false, signed_in_when: null }, { class: "subs" })).toBe(true);
  });

  it("are recorded for a profile calibrated only by a signed_out_when", () => {
    expect(recordsCandidates({ calibrated: true, signed_in_when: null }, { class: "subs" })).toBe(true);
  });

  it("are never recorded on the Google search profile, its selectors fixed in its block (card G2)", () => {
    const search = { class: "subs", google_product: "search" };
    expect(recordsCandidates({ calibrated: false, signed_in_when: null }, search)).toBe(false);
    expect(recordsCandidates({ calibrated: false, signed_in_when: "a" }, search)).toBe(false);
    expect(recordsCandidates({ calibrated: false, signed_in_when: null }, { class: "subs", google_product: "gemini" })).toBe(true);
    expect(recordsCandidates({ calibrated: false, signed_in_when: null }, { class: "subs" })).toBe(true);
  });

  it("are not recorded once it has a signed_in_when", () => {
    expect(recordsCandidates({ calibrated: true, signed_in_when: 'a[href="/account"]:visible' }, { class: "subs" })).toBe(false);
  });
});
