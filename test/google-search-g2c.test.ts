/**
 * Card G2c (worker three's rv16): a denied navigation's event and a sign-in stop's repoint keep a page's origin and path,
 * never its query. With the line moved, a Google results or Maps query holds people's names and addresses.
 */
import { EventEmitter } from "node:events";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { pino } from "pino";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { NavigationWatcher } from "../src/policy/navigation-watch.ts";
import type { CdpClient } from "../src/chrome/cdp-client.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";
import { runEngine, SEARCH_NO_RAW, SEARCH_SIGNED_OUT, SEARCH_UNCALIBRATED } from "../src/consumers/googlong/fetch.ts";
import { runResolve } from "../src/consumers/googlong/resolve.ts";
import { CACHE_TTL_MS } from "../src/consumers/googlong/routes.ts";
import { runSearch, SearchProfileRawError } from "../src/api/search.ts";
import { engineFor, loadEngines, setGoogleSearchProfile } from "../src/engines/index.ts";

const SEARCH = { id: "gsearch", class: "subs", cdp_port: 7741, login: "google", google_product: "search", domains: ["www.google.com"], grant_sessions: false };
const CALIBRATED = { url: "https://www.google.com/", every: "24h", signed_in_when: "a", calibrated: true };
const registryOf = (over: Record<string, unknown> = {}) =>
  new Registry({
    config: parseConfig(configYaml((doc: any) => {
      doc.profiles.push({ ...SEARCH, ...over });
      doc.defaults = { ...(doc.defaults ?? {}), google_search_profile: "gsearch" };
    })),
    store: new Store(":memory:"),
    version: "0.1.0",
    startedAt: new Date(),
    bindAddress: "127.0.0.1",
    port: 7700,
    quietFile: TEST_QUIET_FILE,
  });
const LEAKS = ["?", "q=", "Jane", "continue="];

/** A CDP client that answers every command and lets the test emit paused requests. */
function fakeClient(): CdpClient & { pause(url: string): void } {
  const emitter = new EventEmitter();
  return Object.assign(emitter, {
    send: async () => ({}),
    pause(url: string) {
      emitter.emit("event", { method: "Fetch.requestPaused", sessionId: "s1", params: { requestId: "r1", frameId: "", request: { url } } });
    },
  }) as unknown as CdpClient & { pause(url: string): void };
}

describe("a denied navigation's event (card G2c, P3)", () => {
  it("names the denied page by origin and path alone, on anon and on the search profile", async () => {
    const registry = registryOf();
    for (const [profileId, url] of [
      ["anon", "https://www.google.com/search?q=Jane+Doe"],
      ["gsearch", "https://www.google.com/maps?q=Jane+Doe+1+Main+St"],
    ] as const) {
      const watcher = new NavigationWatcher({ registry, profile: registry.profile(profileId)!, logger: pino({ level: "silent" }), daemonOrigin: () => ({ host: "127.0.0.1", port: 7700 }) });
      const client = fakeClient();
      await watcher.start(client);
      client.pause(url);
      await new Promise((resolve) => setTimeout(resolve, 20));
      const denied = registry.store.queryEvents({ profile: profileId, type: "policy.denied", limit: 5 });
      expect(denied, profileId).toHaveLength(1);
      expect(denied[0]!.msg).toContain(`(${url.split("?")[0]})`);
      for (const leak of LEAKS) expect(denied[0]!.msg, `${profileId} ${leak}`).not.toContain(leak);
    }
  });
});

describe("a sign-in stop's repoint (card G2c, low)", () => {
  it("says where the live view now opens by origin and path alone", () => {
    const registry = registryOf();
    const challenge = registry.raiseChallenge({ profile: "gsearch", kind: "login", url: "https://www.google.com/search", title: "Sign in", reason: "signed out", during: "session" });
    const stopped = "https://accounts.google.com/v3/signin/challenge/pwd?continue=https%3A%2F%2Fwww.google.com%2Fsearch%3Fq%3DJane";
    registry.noteHandover(challenge.id, { ok: false, reason: "login_required", step: "answer", detail: "x", url: stopped });
    const repointed = registry.store.queryEvents({ profile: "gsearch", type: "challenge.repointed", limit: 5 });
    expect(repointed).toHaveLength(1);
    expect(repointed[0]!.msg).toBe("the live view now opens where the sign-in stopped: https://accounts.google.com/v3/signin/challenge/pwd");
    for (const leak of LEAKS) expect(repointed[0]!.msg, leak).not.toContain(leak);
  });
});

describe("no raw page from the search profile, and resolve refused as the engine is (card G2c)", () => {
  beforeAll(async () => {
    await loadEngines();
  });
  afterEach(() => setGoogleSearchProfile("anon"));
  const ask = { q: "x", page: 1, gl: null, hl: null, params: {} } as never;
  it("refuses a consumer's raw page on the search profile, bad_request, and nothing else for it", async () => {
    setGoogleSearchProfile("gsearch");
    const registry = registryOf({ keepalive: CALIBRATED });
    expect(await runEngine(registry, engineFor("google")!, ask, { raw: true })).toMatchObject({ ok: false, error: { code: "bad_request", message: SEARCH_NO_RAW } });
    expect((await runEngine(registry, engineFor("google")!, ask, {}) as { error?: { code?: string } }).error?.code).not.toBe("bad_request");
    setGoogleSearchProfile("anon");
    expect((await runEngine(registry, engineFor("google")!, ask, { raw: true }) as { error?: { code?: string } }).error?.code).not.toBe("bad_request");
  });
  it("refuses POST /api/search on the search profile", async () => {
    setGoogleSearchProfile("gsearch");
    await expect(runSearch(registryOf({ keepalive: CALIBRATED }), "x")).rejects.toBeInstanceOf(SearchProfileRawError);
  });
  it("refuses a search-profile token signed out or uncalibrated, as the engine path does", async () => {
    const mint = (registry: Registry) => registry.store.mintResolveToken({ profile: "gsearch", engine: "google", target: "https://www.google.com/url?q=x" }, CACHE_TTL_MS);
    const uncalibrated = registryOf();
    expect(await runResolve(uncalibrated, { tokens: [mint(uncalibrated)] })).toMatchObject({ error: { code: "auth_required", message: SEARCH_UNCALIBRATED } });
    const signedOut = registryOf({ keepalive: CALIBRATED });
    signedOut.store.setKeepalive({ profile: "gsearch", mode: "interval", last_at: new Date().toISOString(), last_result: "login_required", next_at: null, expires_at: null });
    expect(await runResolve(signedOut, { tokens: [mint(signedOut)] })).toMatchObject({ error: { code: "auth_required", message: SEARCH_SIGNED_OUT } });
    const fine = registryOf({ keepalive: CALIBRATED });
    expect((await runResolve(fine, { tokens: [mint(fine)] }) as { error?: { code?: string } }).error?.code).not.toBe("auth_required");
  });
});
