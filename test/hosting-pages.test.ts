/**
 * Plan 6ad784c: the hosted mirror's pages (hosting/pages.js), held to the contract the daemon's publish writes to:
 * the front page's documents where they always were, another page's under pages/<id>, and a reader's state for it
 * under readers/<uid>/pages/<id>, never their front-page row.
 */
import { describe, expect, it } from "vitest";
import { placesOf, routeOf } from "../hosting/pages.js";

describe("the hosted mirror's pages", () => {
  it("reads which page a route asks for, and what of it", () => {
    expect(routeOf("/api/front")).toEqual({ page: "front", part: "" });
    expect(routeOf("/api/front/calendar")).toEqual({ page: "front", part: "calendar" });
    expect(routeOf("/api/front/order")).toEqual({ page: "front", part: "order" });
    expect(routeOf("/api/pages/localnews")).toEqual({ page: "localnews", part: "" });
    expect(routeOf("/api/pages/localnews/status")).toEqual({ page: "localnews", part: "status" });
    // Not a page's route, or not a page's id: none.
    for (const path of ["/api/front/refresh", "/api/pages", "/api/pages/", "/api/pages/front", "/api/pages/Local News", "/api/pages/..%2Fmeta", "/api/pages/local/news", "/api/pages/%E0%A4%A"]) expect(routeOf(path), path).toBeNull();
  });

  it("puts the front page's documents where they always were, and another page's under its own", () => {
    const front = placesOf("front");
    expect([front.meta, front.calendar, front.sources("2026-10-29"), front.index("banner", "2026-10-28"), front.reader("u1")]).toEqual([
      ["frontPage", "meta"],
      ["frontPage", "calendar"],
      ["days", "2026-10-29", "sources"],
      ["index", "banner__2026-10-28"],
      ["readers", "u1"],
    ]);
    const local = placesOf("localnews");
    expect([local.meta, local.calendar, local.sources("2026-10-29"), local.index("southbmore", "2026-10-28"), local.reader("u1")]).toEqual([
      ["pages", "localnews"],
      ["pages", "localnews", "calendar", "current"],
      ["pages", "localnews", "days", "2026-10-29", "sources"],
      ["pages", "localnews", "index", "southbmore__2026-10-28"],
      ["readers", "u1", "pages", "localnews"],
    ]);
    // Firestore's paths alternate collection and document: a document an even number of segments, a collection odd.
    for (const segments of [local.meta, local.calendar, local.index("a", "b"), local.reader("u")]) expect(segments.length % 2).toBe(0);
    expect(local.sources("d").length % 2).toBe(1);
  });
});
