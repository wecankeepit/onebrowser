/**
 * Card G2d, the sweep: once signed in, the search profile's pages are seen only by the Google recipes' parser, its
 * keep-alive's two counts, its sign-in recipe and the owner's own live view. Every other path that opens a page on
 * a profile chosen by URL or by name refuses it: session grants, /via/ and split DNS (fetchVia), the M28 reading
 * interception, the CA's and the DNS responder's domain list, and task leases. And the sign-in recipe re-checks for a
 * challenge frame between its two fill attempts.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { grantSession } from "../src/api/sessions.ts";
import { fetchVia, fetchViaAsset } from "../src/via/fetch.ts";
import { claimingProfile } from "../src/reading/front.ts";
import { permittedDomains } from "../src/tls/ca.ts";
import { TaskLeases } from "../src/tasks/leases.ts";
import { SEARCH_PROFILE_PRIVATE } from "../src/policy/google-domains.ts";
import { typeAndPress } from "../src/recipes/google-search-sign-in.ts";
import type { RecipeContext } from "../src/recipes/index.ts";
import type { Page } from "playwright-core";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const SEARCH = { id: "gsearch", class: "subs", cdp_port: 7741, login: "google", google_product: "search", domains: ["www.google.com"], grant_sessions: false };
const registryOf = (moved = true) =>
  new Registry({
    config: parseConfig(configYaml((doc: any) => {
      doc.profiles.push(SEARCH);
      if (moved) doc.defaults = { ...(doc.defaults ?? {}), google_search_profile: "gsearch" };
    })),
    store: new Store(":memory:"),
    version: "0.1.0",
    startedAt: new Date(),
    bindAddress: "127.0.0.1",
    port: 7700,
    quietFile: TEST_QUIET_FILE,
  });
const RESULTS = "https://www.google.com/search?q=Jane+Doe";

describe("session grants (card G2d)", () => {
  it("the loader refuses a search profile that does not say grant_sessions: false", () => {
    expect(() => parseConfig(configYaml((doc: any) => doc.profiles.push({ ...SEARCH, grant_sessions: undefined })))).toThrow(/grants no sessions: grant_sessions: false/);
  });
  it("grantSession refuses the search profile whatever its flag, its event without the query", () => {
    const registry = registryOf();
    (registry.profile("gsearch") as { grant_sessions: boolean }).grant_sessions = true;
    const outcome = grantSession(registry, { url: RESULTS, caller: "100.64.0.9" }, { bindAddress: "127.0.0.1", port: 7700 });
    expect(outcome).toMatchObject({ ok: false, status: 403, body: { error: "sessions_not_granted" } });
    expect(JSON.stringify(outcome)).toContain(SEARCH_PROFILE_PRIVATE);
    const said = registry.store.queryEvents({ profile: "gsearch", type: "policy.denied", limit: 5 });
    expect(said).toHaveLength(1);
    for (const leak of ["?", "q=", "Jane"]) expect(said[0]!.msg, leak).not.toContain(leak);
  });
  it("a denial naming another profile prints its URL without the query", () => {
    const registry = registryOf();
    grantSession(registry, { url: RESULTS, profile: "anon", caller: "100.64.0.9" }, { bindAddress: "127.0.0.1", port: 7700 });
    for (const e of registry.store.queryEvents({ type: "policy.denied", limit: 5 })) for (const leak of ["?", "q=", "Jane"]) expect(e.msg, leak).not.toContain(leak);
  });
});

describe("/via/ and split DNS, the reading interception, the domain list, leases (card G2d)", () => {
  it("fetchVia and fetchViaAsset refuse the search profile before anything opens", async () => {
    const registry = registryOf();
    const profile = registry.profile("gsearch")!;
    expect(await fetchVia(registry, profile, RESULTS)).toEqual({ kind: "refused", reason: SEARCH_PROFILE_PRIVATE, status: 403 });
    expect(await fetchViaAsset(registry, profile, "https://www.google.com/logo.png")).toEqual({ kind: "refused", reason: SEARCH_PROFILE_PRIVATE, status: 403 });
  });
  it("the reading interception never resolves a page to the search profile", () => {
    const registry = registryOf();
    expect(claimingProfile(RESULTS, registry.allProfiles())).toEqual({ refused: SEARCH_PROFILE_PRIVATE });
  });
  it("leaves the search profile's host out of the CA's and the responder's domains, line moved or not", () => {
    for (const moved of [true, false]) {
      const domains = permittedDomains(registryOf(moved).allProfiles());
      expect(domains).not.toContain("www.google.com");
      expect(domains.length).toBeGreaterThan(0);
    }
  });
  it("leases no tab on the search profile", async () => {
    const dir = mkdtempSync(join(tmpdir(), "g2d-leases-"));
    try {
      const leases = new TaskLeases(registryOf(), { policyDir: dir, tasksDir: dir, uploadsDir: dir, openTab: async () => { throw new Error("no tab"); } });
      expect(await leases.lease("gsearch", RESULTS)).toMatchObject({ ok: false, status: 403, error: "not_leasable" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("a challenge frame between the recipe's two fill attempts (card G2d)", () => {
  it("makes no second fill once a challenge frame has come", async () => {
    const typed: string[] = [];
    const frame = {};
    let iframes: string[] = [];
    const handle = (isBox: boolean) => {
      let value = "";
      return {
        ownerFrame: async () => frame,
        evaluate: async () => "accounts.google.com",
        fill: async (v: string) => {
          typed.push(v);
          value = v.slice(1);
          iframes = ["https://www.google.com/recaptcha/api2/anchor"];
        },
        inputValue: async () => (isBox ? value : ""),
        focus: async () => {},
        click: async () => {},
        dispose: async () => {},
      };
    };
    const box = handle(true);
    const next = handle(false);
    const page = {
      url: () => "https://accounts.google.com/v3/signin/identifier",
      mainFrame: () => frame,
      frames: () => [frame],
      evaluate: async () => iframes,
      locator: (selector: string) => ({ first: () => ({ elementHandle: async () => (selector.includes("Next") ? next : box) }) }),
    } as unknown as Page;
    const context = { stepTimeoutMs: 1_000, focusStolen: () => {} } as unknown as RecipeContext;
    expect(await typeAndPress(context, page, "input", "#identifierNext button", "someone@example.test", "email")).toEqual({ stop: "a challenge frame came while the email was being typed" });
    expect(typed).toHaveLength(1);
  });
});
