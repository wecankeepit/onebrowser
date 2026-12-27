import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { parseConfig, type ResolvedProfile } from "../src/config/load.ts";
import { decideNavigation, NO_DAEMON_ORIGIN, type EnforcedProfile } from "../src/policy/enforce.ts";
import { resolveProfile, type ProfileFacts } from "../src/policy/resolve.ts";
import { isGoogleSearchUrl } from "../src/policy/google-domains.ts";
import { engineFor, loadEngines, setGoogleSearchProfile } from "../src/engines/index.ts";
import { configYaml } from "./helpers.ts";
import { engineAllowed } from "../src/consumers/googlong/index.ts";

const SEARCH = { id: "gsearch", class: "subs", cdp_port: 7741, login: "google", google_product: "search", domains: ["www.google.com"], grant_sessions: false };
const withSearch = (over: Record<string, unknown> = {}, line?: string, extra?: Record<string, unknown>) =>
  configYaml((doc: any) => {
    doc.profiles.push({ ...SEARCH, ...over });
    if (extra) doc.profiles.push(extra);
    if (line !== undefined) doc.defaults = { ...(doc.defaults ?? {}), google_search_profile: line };
  });
const searchOf = (yaml: string) => parseConfig(yaml).profiles.find((p) => p.id === "gsearch") as ResolvedProfile & { google_product?: string; google_search?: true };

describe("the loader (card G2)", () => {
  it("accepts the search profile, and marks it google_search only where the line names it", () => {
    expect(searchOf(withSearch())).toMatchObject({ google_product: "search", domains: ["www.google.com"], grant_sessions: false });
    expect(searchOf(withSearch())).not.toHaveProperty("google_search");
    expect(parseConfig(withSearch()).google_search_profile).toBe("anon");
    expect(searchOf(withSearch({}, "gsearch"))).toMatchObject({ google_search: true });
    expect(parseConfig(withSearch({}, "gsearch")).google_search_profile).toBe("gsearch");
    // Absent line, no search profile: as before card G2.
    expect(parseConfig(configYaml()).google_search_profile).toBe("anon");
    expect(parseConfig(configYaml()).profiles.some((p) => "google_search" in p)).toBe(false);
  });
  it("refuses any other shape of search profile", () => {
    expect(() => parseConfig(withSearch({ domains: ["www.google.com", "example.com"] }))).toThrow(/claims www.google.com and nothing else/);
    expect(() => parseConfig(withSearch({ domains: ["mail.google.com"] }))).toThrow(/claims www.google.com and nothing else/);
    expect(() => parseConfig(withSearch({ login: "site" }))).toThrow(/signs in with Google: login: google/);
    expect(() => parseConfig(withSearch({ reachable_by_consumers: true, grant_sessions: false }))).toThrow(/no consumer names it/);
    expect(() => parseConfig(withSearch({ google_product: undefined }))).toThrow(/Google/);
    expect(() => parseConfig(withSearch({}, undefined, { ...SEARCH, id: "gsearch2", cdp_port: 7742, domains: ["www.google.com"] }))).toThrow(/at most one google_product: search profile/);
  });
  it("refuses a line naming neither anon nor the search profile", () => {
    expect(() => parseConfig(withSearch({}, "nobody"))).toThrow(/neither the anon profile nor a google_product: search profile/);
    expect(() => parseConfig(withSearch({}, "nytimes"))).toThrow(/neither the anon profile/);
    expect(() => parseConfig(configYaml((doc: any) => (doc.defaults = { ...(doc.defaults ?? {}), google_search_profile: "gsearch" })))).toThrow(/neither the anon profile/);
  });
});

describe("enforcement and routing (card G2)", () => {
  const facts = (switched: boolean, enabled = true): ProfileFacts[] => [
    { id: "anon", class: "anon", domains: [], enabled: true },
    { id: "gsearch", class: "subs", domains: ["www.google.com"], enabled, ...(switched ? { google_search: true as const } : {}) },
    { id: "nytimes", class: "subs", domains: ["nytimes.com"], enabled: true },
  ];
  const anon = (switched: boolean): EnforcedProfile => ({ ...facts(switched)[0]!, google_sso: { enabled: false } });
  const search = (switched: boolean): EnforcedProfile => ({ ...facts(switched)[1]!, google_sso: { enabled: true }, login: "google", google_product: "search" });
  const decide = (url: string, profile: EnforcedProfile, switched: boolean) => decideNavigation(url, profile, facts(switched), NO_DAEMON_ORIGIN);
  const RESULTS = ["https://www.google.com/", "https://www.google.com/webhp", "https://www.google.com/search?q=x", "https://www.google.com/search?q=x&udm=2", "https://www.google.com/url?q=https://example.org/", "https://www.google.com/sorry/index?continue=x"];

  it("opens Google's results paths on the search profile, and only those", () => {
    for (const url of RESULTS) expect(decide(url, search(true), true), url).toMatchObject({ allowed: true, reason: "google_search" });
    for (const url of ["https://www.google.com/maps", "https://www.google.com/travel/flights", "https://www.google.com/finance/", "https://www.google.com/books/edition/x", "https://www.google.com/searchx"]) {
      expect(decide(url, search(true), true), url).toMatchObject({ allowed: false, reason: "google_on_subs" });
    }
    for (const url of ["https://mail.google.com/mail/u/0/", "https://drive.google.com/", "https://www.youtube.com/watch?v=x", "https://myaccount.google.com/", "https://images.google.com/", "https://gemini.google.com/app"]) {
      expect(decide(url, search(true), true), url).toMatchObject({ allowed: false, reason: "google_on_subs" });
    }
    expect(decide("https://accounts.google.com/ServiceLogin", search(true), true)).toMatchObject({ allowed: true, reason: "sso" });
    // A search-product profile that has not claimed the host opens nothing of it.
    expect(decide("https://www.google.com/search?q=x", { ...search(true), domains: [] }, true)).toMatchObject({ allowed: false, reason: "google_on_subs" });
  });
  it("refuses the results paths on anon once the line names the search profile, and nothing else of Google's", () => {
    for (const url of RESULTS) expect(decide(url, anon(true), true), url).toMatchObject({ allowed: false, reason: "google_search_moved" });
    expect(decide("https://www.youtube.com/watch?v=x", anon(true), true)).toMatchObject({ allowed: true });
    expect(decide("https://www.google.com/maps", anon(true), true)).toMatchObject({ allowed: true });
    // No fall back: the search profile switched off still keeps them from anon.
    expect(decideNavigation("https://www.google.com/search?q=x", anon(true), facts(true, false), NO_DAEMON_ORIGIN)).toMatchObject({ allowed: false, reason: "google_search_moved" });
    // The line at anon: anon serves them, as before.
    for (const url of RESULTS) expect(decide(url, anon(false), false), url).toMatchObject({ allowed: true, reason: "google_on_anon" });
  });
  it("routes the results paths to the search profile once named, even switched off, and to anon otherwise", () => {
    expect(resolveProfile("https://www.google.com/search?q=x", facts(true))).toMatchObject({ profile: "gsearch", reason: "google_search" });
    expect(resolveProfile("https://www.google.com/search?q=x", facts(true, false))).toMatchObject({ profile: "gsearch" });
    expect(resolveProfile("https://www.google.com/search?q=x", facts(false))).toMatchObject({ profile: "anon", reason: "google" });
    expect(resolveProfile("https://www.google.com/maps", facts(true))).toMatchObject({ profile: "anon", reason: "google" });
    expect(isGoogleSearchUrl("https://google.com/search?q=x")).toBe(true);
    expect(isGoogleSearchUrl("https://www.google.com/searchbyimage")).toBe(false);
  });
});

describe("the Google recipes follow the line (card G2)", () => {
  beforeAll(async () => {
    await loadEngines();
  });
  afterEach(() => setGoogleSearchProfile("anon"));
  it("runs google, google_videos and google_images on the profile the line names, every other recipe as before", () => {
    const before = engineFor("google");
    expect(before!.profile).toBe("anon");
    setGoogleSearchProfile("gsearch");
    for (const id of ["google", "google_videos", "google_images"]) expect(engineFor(id)!.profile, id).toBe("gsearch");
    expect(engineFor("tapesearch")!.profile).toBe("tapesearch");
    expect(engineFor("reverse_image_bing")!.profile).toBe("anon");
    // The recipe itself is the same but for its profile.
    expect(engineFor("google")!.url({ query: "x" } as never)).toBe(before!.url({ query: "x" } as never));
    setGoogleSearchProfile("anon");
    expect(engineFor("google")).toBe(before);
  });
});

describe("a queue's profile list meets the line (cards G2 and v3)", () => {
  beforeAll(async () => {
    await loadEngines();
  });
  afterEach(() => setGoogleSearchProfile("anon"));
  it("allows a Google engine where the queue's profiles hold the profile the line names, and no other", () => {
    expect(engineAllowed("google", undefined, ["anon"])).toBe(true);
    setGoogleSearchProfile("gsearch");
    expect(engineAllowed("google", undefined, ["anon"])).toBe(false);
    expect(engineAllowed("google_videos", ["google_videos"], ["anon"])).toBe(false);
    expect(engineAllowed("google", undefined, ["anon", "gsearch"])).toBe(true);
    expect(engineAllowed("reverse_image_bing", undefined, ["anon"])).toBe(true);
  });
});

describe("the navigation watch's own facts (card G2)", () => {
  it("carries google_search in both of the profiles it builds by hand", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync("src/policy/navigation-watch.ts", "utf8");
    const enforced = source.slice(source.indexOf("#enforcedProfile(): EnforcedProfile {"));
    expect(enforced.slice(0, 1600)).toContain("google_search: true as const");
    const facts = source.slice(source.indexOf("#profileFacts(): ProfileFacts[] {"));
    expect(facts.slice(0, 800)).toContain("google_search: true as const");
  });
});
