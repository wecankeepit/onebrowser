/**
 * Plan 08259fa (1): each bmoreTGIF source's `submit`, where a sponsor asks it
 * for a listing — an http(s) form or page, a mailto: address, or "none (…)"
 * with the reason — shown as the last line of its background on the Make tab.
 */
import { describe, expect, it } from "vitest";
import { bmoretgifSourcesSchema, submitValue, type BmoretgifSource } from "../src/bmoretgif/sources.ts";

const source = (over: Partial<BmoretgifSource> = {}): BmoretgifSource => ({ id: "bmoreart", label: "BmoreArt", profile: "anon", url: "https://bmoreart.test/events", kind: "page", ...over });

describe("a source's submit line", () => {
  it("takes a form's address, a mailto: address, or none with its reason", () => {
    // BmoreArt's form (run 50's capture names it) and its events address; a source that takes none, why in a few words.
    for (const submit of ["https://bmoreart.com/submit-events", "http://site.test/listings?add=1", "mailto:events@bmoreart.test", "none (its own programme)"]) {
      expect(bmoretgifSourcesSchema.parse([source({ submit })])[0]!.submit, submit).toBe(submit);
    }
    expect(bmoretgifSourcesSchema.parse([source()])[0]!.submit).toBeUndefined();
  });

  it("refuses anything a reader could not follow or a bare word", () => {
    for (const submit of ["", "events@bmoreart.test", "mailto:", "mailto:events@bmoreart", "mailto:events@bmoreart.test?subject=x", "ftp://bmoreart.test/", "javascript:alert(1)", "none", "none ()", "None (its own programme)", "none (a)(b)", "submit-events"]) {
      expect(submitValue(submit), submit).toBe(false);
      expect(() => bmoretgifSourcesSchema.parse([source({ submit })]), submit).toThrow(/mailto/);
    }
  });
});
