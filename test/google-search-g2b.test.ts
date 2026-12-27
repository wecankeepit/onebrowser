/**
 * Card G2b (worker three's rv14 on 59381fb and 456e20a): Google's results on any country domain or a trailing-dot host
 * refused on anon once the line moves; a login challenge keeps a page's origin and path, never its query; no drift page
 * from a sign-in host; an uncalibrated marker answers auth_required; POST /api/search follows the line; the loader
 * refuses a front-page source on the search profile and a search profile with google_sso off.
 */
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { decideNavigation, NO_DAEMON_ORIGIN, type EnforcedProfile } from "../src/policy/enforce.ts";
import { resolveProfile, type ProfileFacts } from "../src/policy/resolve.ts";
import { isGoogleResultsHost, isGoogleSearchUrl } from "../src/policy/google-domains.ts";
import { keepDrift, originAndPath, runEngine, searchSignedOut, SEARCH_UNCALIBRATED } from "../src/consumers/googlong/fetch.ts";
import { runSearch, ProfileUnavailableError, SearchProfileRawError } from "../src/api/search.ts";
import { engineFor, loadEngines, setGoogleSearchProfile } from "../src/engines/index.ts";
import type { EngineRecipe } from "../src/engines/index.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const SEARCH = { id: "gsearch", class: "subs", cdp_port: 7741, login: "google", google_product: "search", domains: ["www.google.com"], grant_sessions: false };
const yamlWith = (over: Record<string, unknown> = {}, mutate: (doc: any) => void = () => {}) =>
  configYaml((doc: any) => {
    doc.profiles.push({ ...SEARCH, ...over });
    doc.defaults = { ...(doc.defaults ?? {}), google_search_profile: "gsearch" };
    mutate(doc);
  });
const registryOf = (yaml: string, driftDir?: string) =>
  new Registry({ config: parseConfig(yaml), store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE, ...(driftDir ? { driftDir } : {}) });

describe("Google's results on every host it serves them (card G2b, P1)", () => {
  const facts: ProfileFacts[] = [
    { id: "anon", class: "anon", domains: [], enabled: true },
    { id: "gsearch", class: "subs", domains: ["www.google.com"], enabled: true, google_search: true },
  ];
  const anon: EnforcedProfile = { ...facts[0]!, google_sso: { enabled: false } };
  const search: EnforcedProfile = { ...facts[1]!, google_sso: { enabled: true }, login: "google", google_product: "search" };
  const MOVED = ["https://www.google.com./search?q=x", "https://www.google.com.:443/search?q=x", "https://www.google.co.uk/search?q=x", "https://google.de/search?q=x", "https://www.google.com.br/url?q=x", "https://www.google.fr/sorry/index"];
  it("refuses each on anon once the line names the search profile, and routes it there", () => {
    for (const url of MOVED) {
      expect(decideNavigation(url, anon, facts, NO_DAEMON_ORIGIN), url).toMatchObject({ allowed: false, reason: "google_search_moved" });
      expect(resolveProfile(url, facts).profile, url).toBe("gsearch");
    }
  });
  it("keeps the path allowlist on country hosts, and no host that is not Google's", () => {
    expect(decideNavigation("https://www.google.co.uk/maps", anon, facts, NO_DAEMON_ORIGIN)).toMatchObject({ allowed: true });
    for (const host of ["google.example.org", "www.google.evil.com", "notgoogle.com", "mail.google.com", "googleusercontent.com"]) expect(isGoogleResultsHost(host), host).toBe(false);
    for (const host of ["www.google.com", "google.com", "www.google.co.uk", "google.de", "www.google.com.", "google.com.au"]) expect(isGoogleResultsHost(host), host).toBe(true);
    expect(isGoogleSearchUrl("https://www.google.co.uk/searchbyimage")).toBe(false);
  });
  it("keeps the country hosts closed on the search profile itself, which claims www.google.com alone", () => {
    expect(decideNavigation("https://www.google.co.uk/search?q=x", search, facts, NO_DAEMON_ORIGIN)).toMatchObject({ allowed: false, reason: "google_on_subs" });
  });
});

describe("a login challenge keeps no query (card G2b, P2)", () => {
  it("records the landed page's origin and path alone, in the event and the challenge row", () => {
    const registry = registryOf(yamlWith());
    const landed = "https://accounts.google.com/v3/signin/identifier?continue=https%3A%2F%2Fwww.google.com%2Fsearch%3Fq%3DJane%2BDoe&flowName=x";
    const answer = searchSignedOut(registry, "gsearch", landed, "a Google results request landed on a sign-in page");
    expect(answer).toMatchObject({ ok: false, error: { code: "auth_required" } });
    const row = registry.store.openChallenges("gsearch")[0]!;
    expect(row.url).toBe("https://accounts.google.com/v3/signin/identifier");
    const said = JSON.stringify(registry.store.queryEvents({ profile: "gsearch", limit: 50 })) + JSON.stringify(row);
    for (const leak of ["?", "q=", "continue=", "Jane"]) expect(said, leak).not.toContain(leak);
    expect(originAndPath("https://www.google.com/search?q=Jane")).toBe("https://www.google.com/search");
  });
});

describe("no drift page from a sign-in host (card G2b (e))", () => {
  let dir = "";
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  it("keeps a results page's drift, and never a sign-in host's", () => {
    dir = mkdtempSync(join(tmpdir(), "g2b-drift-"));
    const registry = registryOf(yamlWith(), dir);
    // On anon: since card G2d the search profile keeps no drift page at all (google-search-g2d.test.ts).
    const recipe = { id: "google", profile: "anon" } as unknown as EngineRecipe;
    keepDrift(registry, recipe, "<html><body>a page</body></html>", "https://accounts.google.com/v3/signin/identifier");
    expect(readdirSync(dir)).toHaveLength(0);
    keepDrift(registry, recipe, "<html><body>a page</body></html>", "https://www.google.com/search");
    expect(readdirSync(dir).length).toBeGreaterThan(0);
  });
});

describe("the line moved, the marker not measured (card G2b (f)) and POST /api/search (b)", () => {
  beforeAll(async () => {
    await loadEngines();
  });
  afterEach(() => setGoogleSearchProfile("anon"));
  const ask = { q: "x", page: 1, gl: null, hl: null, params: {} } as never;
  it("answers auth_required in its own words where the keep-alive is not calibrated, and goes on once it is", async () => {
    setGoogleSearchProfile("gsearch");
    const bare = await runEngine(registryOf(yamlWith()), engineFor("google")!, ask, {});
    expect(bare).toMatchObject({ ok: false, error: { code: "auth_required", message: SEARCH_UNCALIBRATED } });
    const uncalibrated = await runEngine(registryOf(yamlWith({ keepalive: { url: "https://www.google.com/", every: "24h", calibrated: false } })), engineFor("google_images")!, ask, {});
    expect(uncalibrated).toMatchObject({ error: { code: "auth_required", message: SEARCH_UNCALIBRATED } });
    const calibrated = await runEngine(registryOf(yamlWith({ keepalive: { url: "https://www.google.com/", every: "24h", signed_in_when: "a", calibrated: true } })), engineFor("google")!, ask, {});
    expect((calibrated as { error?: { code?: string } }).error?.code).not.toBe("auth_required");
  });
  it("runs POST /api/search on the profile the line names (card G2c: refused on the search profile itself)", async () => {
    const registry = registryOf(yamlWith());
    setGoogleSearchProfile("gsearch");
    await expect(runSearch(registry, "x")).rejects.toBeInstanceOf(SearchProfileRawError);
    setGoogleSearchProfile("anon");
    await expect(runSearch(registry, "x")).rejects.toThrow(/the anon profile is/);
    setGoogleSearchProfile("nobody");
    await expect(runSearch(registry, "x")).rejects.toBeInstanceOf(ProfileUnavailableError);
  });
});

describe("the loader (card G2b (a), (c))", () => {
  it("refuses a front-page source on the search profile, by name", () => {
    const source = (profile: string) => (doc: any) => (doc.front_page = { enabled: true, hour: 5, api_key: "env:GEMINI_API_KEY", sources: [{ id: "g", label: "G", profile, url: "https://www.google.com/" }] });
    expect(() => parseConfig(yamlWith({}, source("gsearch")))).toThrow(/"gsearch" is the Google search profile, which serves the Google recipes alone/);
  });
  it("refuses a search profile with google_sso off, there or by default", () => {
    expect(() => parseConfig(yamlWith({ google_sso: { enabled: false } }))).toThrow(/google_sso stays enabled/);
    expect(() => parseConfig(yamlWith({}, (doc) => (doc.defaults.google_sso = { ...(doc.defaults.google_sso ?? {}), enabled: false })))).toThrow(/google_sso stays enabled/);
  });
});
