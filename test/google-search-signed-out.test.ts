/**
 * Card G2, step two: the Google search profile signed out is `auth_required` with the owner's attention, never a
 * fall back to anon; `resolve` answers the search profile's own tokens and refuses anon's from before the switch.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { parseConfig, type ResolvedProfile } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { runEngine, searchSessionGone, SEARCH_SIGNED_OUT } from "../src/consumers/googlong/fetch.ts";
import { runResolve } from "../src/consumers/googlong/resolve.ts";
import { CACHE_TTL_MS } from "../src/consumers/googlong/routes.ts";
import { engineFor, loadEngines, setGoogleSearchProfile } from "../src/engines/index.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const SEARCH = { id: "gsearch", class: "subs", cdp_port: 7741, login: "google", google_product: "search", domains: ["www.google.com"], grant_sessions: false };
const KEEPALIVE = { url: "https://www.google.com/", every: "24h", signed_in_when: 'a[href^="https://accounts.google.com/SignOutOptions"]', signed_out_when: 'a[href^="https://accounts.google.com/ServiceLogin"]' };
const config = (moved: boolean, keepalive: Record<string, unknown> | null = null) =>
  parseConfig(
    configYaml((doc: any) => {
      doc.profiles.push({ ...SEARCH, ...(keepalive ? { keepalive } : {}) });
      if (moved) doc.defaults = { ...(doc.defaults ?? {}), google_search_profile: "gsearch" };
    }),
  );
// Card G2b (f): the line moved, an uncalibrated marker answers auth_required before anything else is asked; these
// cases are of a measured one.
const CALIBRATED = { ...KEEPALIVE, calibrated: true };
const registryFor = (moved: boolean) => {
  const store = new Store(":memory:");
  return new Registry({ config: config(moved, CALIBRATED), store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
};
const code = (envelope: unknown) => (envelope as { error?: { code?: string } }).error?.code;
const message = (envelope: unknown) => (envelope as { error?: { message?: string } }).error?.message ?? "";

describe("a page that says the search profile's session is gone (card G2)", () => {
  const profileOf = (keepalive: Record<string, unknown> | null, moved = true) => config(moved, keepalive).profiles.find((p) => p.id === "gsearch") as ResolvedProfile;
  const counts = (n: number) => async () => n;
  it("reads a sign-in page, and the signed-out marker once calibrated, on the search profile alone", async () => {
    const calibrated = profileOf({ ...KEEPALIVE, calibrated: true });
    expect(await searchSessionGone(calibrated, "login", counts(0))).toBe("a Google results request landed on a sign-in page");
    expect(await searchSessionGone(calibrated, null, counts(1))).toBe("a Google results page showed the signed-out marker");
    expect(await searchSessionGone(calibrated, null, counts(0))).toBeNull();
    expect(await searchSessionGone(calibrated, null, async () => Promise.reject(new Error("closed")))).toBeNull();
    // Uncalibrated, the marker is not consulted; a sign-in page still is.
    const uncalibrated = profileOf({ ...KEEPALIVE, calibrated: false });
    expect(await searchSessionGone(uncalibrated, null, counts(1))).toBeNull();
    expect(await searchSessionGone(uncalibrated, "login", counts(0))).not.toBeNull();
    // Not the search profile (the line at anon, or another profile): nothing.
    expect(await searchSessionGone(profileOf({ ...KEEPALIVE, calibrated: true }, false), "login", counts(1))).toBeNull();
    const anon = config(true).profiles.find((p) => p.class === "anon")!;
    expect(await searchSessionGone(anon, "login", counts(1))).toBeNull();
    expect(await searchSessionGone(undefined, "login", counts(1))).toBeNull();
  });
});

describe("a Google recipe on the signed-out search profile (card G2)", () => {
  beforeAll(async () => {
    await loadEngines();
  });
  afterEach(() => setGoogleSearchProfile("anon"));
  const ask = { q: "x", page: 1, gl: null, hl: null, params: {} } as never;
  const signedOut = (registry: Registry, profile: string) =>
    registry.store.setKeepalive({ profile, mode: "interval", last_at: new Date().toISOString(), last_result: "login_required", next_at: null, expires_at: null });

  it("is refused auth_required before any navigation, in the owner's words", async () => {
    const registry = registryFor(true);
    setGoogleSearchProfile("gsearch");
    signedOut(registry, "gsearch");
    const envelope = await runEngine(registry, engineFor("google")!, ask, {});
    expect(code(envelope)).toBe("auth_required");
    expect(message(envelope)).toBe(SEARCH_SIGNED_OUT);
  });
  it("is not refused so where the keep-alive did not say so, nor on anon with the line at anon", async () => {
    const registry = registryFor(true);
    setGoogleSearchProfile("gsearch");
    // Signed in or unknown: the request goes on (and meets "not running" here, with no browser).
    expect(code(await runEngine(registry, engineFor("google")!, ask, {}))).not.toBe("auth_required");
    const before = registryFor(false);
    signedOut(before, "anon");
    expect(code(await runEngine(before, engineFor("google")!, ask, {}))).not.toBe("auth_required");
  });
});

describe("resolve across the switch (card G2)", () => {
  let registry: Registry;
  beforeEach(() => {
    registry = registryFor(true);
  });
  const mint = (profile: string) => registry.store.mintResolveToken({ profile, engine: "google", target: "https://www.google.com/url?q=x" }, CACHE_TTL_MS);

  it("refuses a token minted on anon once Google searching has moved, as not_found in our words", async () => {
    const envelope = await runResolve(registry, { tokens: [mint("anon")] });
    expect(code(envelope)).toBe("not_found");
    expect(message(envelope)).toBe("these tokens were minted before Google searching moved to its own profile; search again");
  });
  it("lets the search profile's own token past the reach check, though no consumer may name the profile", async () => {
    const envelope = await runResolve(registry, { tokens: [mint("gsearch")] });
    expect(code(envelope)).not.toBe("blocked_by_policy");
    expect(code(envelope)).not.toBe("not_found");
    // A queue's own profiles list (card v3) still bounds it.
    expect(code(await runResolve(registry, { tokens: [mint("gsearch")] }, { profileAllowed: (id) => id === "anon" }))).toBe("blocked_by_policy");
  });
  it("leaves anon's tokens alone while the line names anon", async () => {
    const before = registryFor(false);
    const token = before.store.mintResolveToken({ profile: "anon", engine: "google", target: "https://www.google.com/url?q=x" }, CACHE_TTL_MS);
    expect(code(await runResolve(before, { tokens: [token] }))).not.toBe("not_found");
    const theirs = before.store.mintResolveToken({ profile: "gsearch", engine: "google", target: "https://www.google.com/url?q=x" }, CACHE_TTL_MS);
    expect(code(await runResolve(before, { tokens: [theirs] }))).toBe("blocked_by_policy");
  });
});
