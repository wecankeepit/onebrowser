/**
 * Card G2, step three: the Google search profile's own sign-in recipe, bound to that profile alone by the loader, held
 * to one attempt per lapse and one a day by the registry, and said by the ledger as daemon-signed. Its page behaviour
 * is pinned by google-search-sign-in.e2e.test.ts.
 */
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry, SIGN_IN_DAILY_CAP } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { signInClass } from "../src/ledger.ts";
import { onSignInHost } from "../src/recipes/google-search-sign-in.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const SECRETS = { account_email: "env:GOOGLE_SEARCH_EMAIL", account_password: "env:GOOGLE_SEARCH_PASSWORD" };
const SEARCH = { id: "gsearch", class: "subs", cdp_port: 7741, login: "google", google_product: "search", domains: ["www.google.com"], grant_sessions: false, sign_in: { recipe: "google-search-sign-in" }, secrets: SECRETS };
const withSearch = (over: Record<string, unknown> = {}, other?: Record<string, unknown>) =>
  configYaml((doc: any) => {
    doc.profiles.push({ ...SEARCH, ...over });
    if (other) doc.profiles.push(other);
    doc.defaults = { ...(doc.defaults ?? {}), google_search_profile: "gsearch" };
  });

describe("the recipe's place (card G2 step three)", () => {
  it("is accepted on the search profile, and on no other", () => {
    expect(parseConfig(withSearch()).profiles.find((p) => p.id === "gsearch")).toMatchObject({ sign_in: { recipe: "google-search-sign-in" } });
    expect(() => parseConfig(withSearch({}, { id: "elsewhere", class: "subs", cdp_port: 7742, domains: ["example.org"], sign_in: { recipe: "google-search-sign-in" }, secrets: SECRETS }))).toThrow(
      /signs in the google_product: search profile alone/,
    );
    expect(() => parseConfig(withSearch({ sign_in: { recipe: "linkedin" } }))).toThrow(/signs in only by google-search-sign-in, or by hand/);
    // By hand alone: no sign_in, no secrets.
    expect(parseConfig(withSearch({ sign_in: undefined, secrets: undefined })).profiles.find((p) => p.id === "gsearch")).toMatchObject({ sign_in: null });
  });
  it("is daemon-signed in the ledger with its recipe and secrets, never otherwise", () => {
    const signed = parseConfig(withSearch()).profiles.find((p) => p.id === "gsearch")!;
    expect(signInClass(signed)).toBe("daemon-signed");
    const byHand = parseConfig(withSearch({ sign_in: undefined, secrets: undefined })).profiles.find((p) => p.id === "gsearch")!;
    expect(signInClass(byHand)).toBe("never");
  });
  it("types only where the page's own top-level address is Google's sign-in host", () => {
    expect(onSignInHost({ url: () => "https://accounts.google.com/v3/signin/identifier?x=1" })).toBe(true);
    for (const url of ["https://accounts.google.com.example.org/", "https://www.google.com/", "https://example.org/accounts.google.com", "not an address"]) {
      expect(onSignInHost({ url: () => url }), url).toBe(false);
    }
  });
});

describe("how often it may try (card G2 step three)", () => {
  const daemon = () =>
    new Registry({ config: parseConfig(withSearch()), store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE, envMtime: () => 1000, signInValues: { resolve: async () => "made-up" } });
  it("tries once a day at most, whatever re-arms the lapse", () => {
    expect(SIGN_IN_DAILY_CAP["google-search-sign-in"]).toBe(1);
    const registry = daemon();
    expect(registry.signInWillAttempt("gsearch")).toBe(true);
    registry.store.appendEvent({ level: "info", profile: "gsearch", type: "challenge.sign_in_started", msg: "x", at: new Date(Date.now() - 23 * 3_600_000).toISOString() });
    // No lapse record: the lapse rule would allow it; the day's cap does not.
    expect(registry.signInAllowed("gsearch")).toBe(true);
    expect(registry.signInWillAttempt("gsearch")).toBe(false);
  });
  it("tries again once the day has passed, and counts only its own profile's attempts", () => {
    const registry = daemon();
    registry.store.appendEvent({ level: "info", profile: "gsearch", type: "challenge.sign_in_started", msg: "x", at: new Date(Date.now() - 25 * 3_600_000).toISOString() });
    registry.store.appendEvent({ level: "info", profile: "anon", type: "challenge.sign_in_started", msg: "x" });
    expect(registry.signInWillAttempt("gsearch")).toBe(true);
  });
});

describe("a burst of signed-out searches (card G2b (g))", () => {
  it("starts one sign-in attempt, however many login challenges are raised", async () => {
    const registry = new Registry({ config: parseConfig(withSearch()), store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE, envMtime: () => 1000, signInValues: { resolve: async () => "made-up" } });
    for (let i = 0; i < 5; i++) {
      registry.raiseChallenge({ profile: "gsearch", kind: "login", url: "https://www.google.com/search", title: "Sign in to the Google search profile", reason: "a Google results request landed on a sign-in page", during: "session" });
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(registry.store.queryEvents({ profile: "gsearch", type: "challenge.sign_in_started", limit: 50 })).toHaveLength(1);
  });
  it("refuses a refresh recipe on the search profile", () => {
    expect(() => parseConfig(withSearch({ refresh: { recipe: "linkedin", margin: "1h" } }))).toThrow(/has no refresh recipe/);
  });
});
