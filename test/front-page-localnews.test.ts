/**
 * Plan 6ad784c: the local news page's sixteen landing pages, as the front page's extractor numbered them (cut from
 * worker two's probes, paths only), held to the furniture rule worker one widened from them (abdfed0): each of the 34
 * furniture links it was widened for is furniture, and none of the 541 stories beside them is.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FURNITURE } from "../src/front-page/extract.ts";

const FIXTURE = JSON.parse(readFileSync("test/fixtures/front-page/localnews-links.json", "utf8")) as { sites: Record<string, { landing: string; stories: string[]; furniture: string[] }> };
// As the page applies it: to a path on the publication's own site (another host's path, "//host/…", is never furniture).
const furniture = new RegExp(FURNITURE, "i");
const own = (paths: string[]) => paths.filter((path) => !path.startsWith("//"));

describe("the local news sites' links, as the furniture rule reads them", () => {
  it("holds what the probes numbered: 34 furniture links and 541 stories on the sites' own hosts", () => {
    const sites = Object.values(FIXTURE.sites);
    expect(Object.keys(FIXTURE.sites)).toHaveLength(15);
    expect(sites.flatMap((s) => s.furniture)).toHaveLength(34);
    expect(sites.flatMap((s) => own(s.stories))).toHaveLength(541);
  });

  it("takes every one of the 34 for furniture, by site", () => {
    for (const [id, site] of Object.entries(FIXTURE.sites)) for (const path of site.furniture) expect(furniture.test(path), `${id} ${path}`).toBe(true);
  });

  it("takes none of the 541 stories for furniture — Baltimore Magazine's /section/<section>/<slug> among them", () => {
    for (const [id, site] of Object.entries(FIXTURE.sites)) for (const path of own(site.stories)) expect(furniture.test(path), `${id} ${path}`).toBe(false);
    expect(FIXTURE.sites["femabibutesitekek"]!.stories.filter((path) => path.startsWith("/section/")).length).toBeGreaterThan(20);
  });

  it("would take a one-segment story slug beginning like furniture for furniture; the 541 hold none", () => {
    // abdfed0's own pin: under a dated or sectioned path such a slug is a story, alone at the root it is not.
    expect(furniture.test("/donations-pour-in-after-the-fire")).toBe(true);
    expect(furniture.test("/2026/10/29/donations-pour-in-after-the-fire")).toBe(false);
    const rootSlugs = Object.values(FIXTURE.sites).flatMap((site) => own(site.stories).filter((path) => path.split("/").filter(Boolean).length === 1));
    expect(rootSlugs.length).toBeGreaterThan(100);
    expect(rootSlugs.filter((path) => furniture.test(path))).toEqual([]);
  });
});
