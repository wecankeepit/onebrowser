/**
 * M32's one exception to "only anon serves Google": the front page's read of
 * the owner's YouTube home page on the google profile. What is pinned is
 * how narrow it is:
 *
 * - the decision allows exactly the granted hosts, on a `login: google`
 *   profile, for a caller holding a grant — and nothing without one;
 * - a grant belongs to one tab of one profile, and is gone when revoked;
 * - a consumer fetch of youtube.com on the google profile is still refused,
 *   even if it named the option;
 * - the read itself is refused without the option, and passes policy with it
 *   only on a Google-signed-in profile;
 * - the navigation watch lets the granted tab through and refuses every other
 *   tab of the same profile, and every other Google host on the granted one.
 *
 * No browser and no network: the watch is driven by the CDP events Chrome
 * would send it.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { pino } from "pino";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { decideNavigation, NO_DAEMON_ORIGIN } from "../src/policy/enforce.ts";
import { GOOGLE_SURFACE_HOSTS } from "../src/policy/google-domains.ts";
import { NavigationWatcher } from "../src/policy/navigation-watch.ts";
import { readAsOperator, runFetch } from "../src/consumers/googlong/fetch-page.ts";
import type { CdpClient } from "../src/chrome/cdp-client.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const YOUTUBE = { hosts: GOOGLE_SURFACE_HOSTS.youtube };

function registryWithGoogle(): Registry {
  const config = parseConfig(
    configYaml((doc: any) => {
      doc.profiles.push({
        id: "google",
        class: "subs",
        cdp_port: 7717,
        login: "google",
        domains: ["myaccount.google.com"],
        enabled: true,
        reachable_by_consumers: true,
        grant_sessions: false,
        google_sso: { clear_session_after_takeover: false },
        sites: [{ id: "newscientist", domains: ["newscientist.com"] }],
      });
    }),
  );
  return new Registry({ config, store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
}

const code = (e: unknown) => (e as { error?: { code?: string } }).error?.code;
const said = (e: unknown) => (e as { error?: { message?: string } }).error?.message ?? "";

let registry: Registry;
beforeEach(() => {
  registry = registryWithGoogle();
});

describe("the decision", () => {
  it("lets a grant open exactly YouTube's home hosts on a profile signed in through Google, and nothing more", () => {
    const google = registry.profile("google")!;
    const decide = (url: string, grant = YOUTUBE as typeof YOUTUBE | null) => decideNavigation(url, google, registry.allProfiles(), NO_DAEMON_ORIGIN, grant);
    expect(decide("https://www.youtube.com/")).toMatchObject({ allowed: true, reason: "google_surface" });
    expect(decide("https://youtube.com/")).toMatchObject({ allowed: true, reason: "google_surface" });
    for (const url of ["https://m.youtube.com/", "https://music.youtube.com/", "https://studio.youtube.com/", "https://www.google.com/search?q=x", "https://youtu.be/abc"]) {
      expect(decide(url), url).toMatchObject({ allowed: false, reason: "google_on_subs" });
    }
    // Without a grant, YouTube is Google-owned like any other host.
    expect(decide("https://www.youtube.com/", null)).toMatchObject({ allowed: false, reason: "google_on_subs" });
  });

  it("grants nothing on a profile that signs in to a site, whatever the grant says", () => {
    const site = registry.profile("nytimes")!;
    expect(decideNavigation("https://www.youtube.com/", site, registry.allProfiles(), NO_DAEMON_ORIGIN, YOUTUBE)).toMatchObject({ allowed: false, reason: "google_on_subs" });
  });
});

describe("a grant", () => {
  it("belongs to one tab of one profile, and is gone when revoked", () => {
    const before = registry.events.length;
    registry.grantGoogleSurface("google", "tab-1", "youtube");
    expect(registry.googleSurfaceGrant("google", "tab-1")).toEqual(YOUTUBE);
    expect(registry.googleSurfaceGrant("google", "tab-2")).toBeNull();
    expect(registry.googleSurfaceGrant("nytimes", "tab-1")).toBeNull();
    expect(registry.googleSurfaceGrant("google", undefined)).toBeNull();
    registry.revokeGoogleSurface("tab-1");
    expect(registry.googleSurfaceGrant("google", "tab-1")).toBeNull();
    // Both ends are events on the google profile, so a grant that outlived its read would show; a second revoke adds nothing.
    registry.revokeGoogleSurface("tab-1");
    const rows = registry.events.slice(0, registry.events.length - before).reverse();
    expect(rows.map((e) => [e.type, e.profile, e.msg.split(":")[0]])).toEqual([
      ["front_page.surface_grant", "google", "granted"],
      ["front_page.surface_grant", "google", "revoked"],
    ]);
  });
});

describe("the doors", () => {
  it("still refuses a consumer fetch of youtube.com on the google profile, even one naming the option", async () => {
    for (const options of [{}, { googleSurface: "youtube" as const }]) {
      const envelope = await runFetch(registry, { url: "https://www.youtube.com/", profile: "google" }, options);
      expect(code(envelope)).toBe("blocked_by_policy");
      expect(said(envelope)).toMatch(/only reads/);
    }
  });

  it("refuses the owner's own read of YouTube without the option, and lets policy pass with it on the google profile only", async () => {
    const without = await readAsOperator(registry, "google", "https://www.youtube.com/", "scroll");
    expect(code(without)).toBe("blocked_by_policy");
    expect(said(without)).toMatch(/Google-owned/);
    // No browser here, so with the option it gets as far as the profile not running: past policy.
    const withIt = await readAsOperator(registry, "google", "https://www.youtube.com/", "scroll", { googleSurface: "youtube" });
    expect(code(withIt)).not.toBe("blocked_by_policy");
    const elsewhere = await readAsOperator(registry, "nytimes", "https://www.youtube.com/", "scroll", { googleSurface: "youtube" });
    expect(code(elsewhere)).toBe("blocked_by_policy");
  });
});

/** The watch, fed the events Chrome sends: two tabs on the google profile, one of them granted. */
describe("the navigation watch", () => {
  function fakeCdp() {
    const handlers = new Map<string, ((event: unknown) => void)[]>();
    const sent: { method: string; params: Record<string, unknown>; sessionId?: string }[] = [];
    const client = {
      on(name: string, fn: (event: unknown) => void) {
        handlers.set(name, [...(handlers.get(name) ?? []), fn]);
      },
      async send(method: string, params: Record<string, unknown> = {}, sessionId?: string) {
        sent.push({ method, params, sessionId });
        if (method === "Page.getFrameTree") return { frameTree: { frame: { id: `root-${sessionId}` } } };
        return {};
      },
    };
    const emit = (method: string, params: Record<string, unknown>, sessionId?: string) => {
      for (const fn of handlers.get("event") ?? []) fn({ method, params, sessionId });
    };
    return { client: client as unknown as CdpClient, sent, emit };
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("lets the granted tab open YouTube's home and refuses it in the other tab, and every other Google host on the granted one", async () => {
    const cdp = fakeCdp();
    const watcher = new NavigationWatcher({ registry, profile: registry.profile("google")!, logger: pino({ level: "silent" }), daemonOrigin: () => registry.daemonOriginFor("google") });
    await watcher.start(cdp.client);
    for (const [session, target] of [["s1", "tab-1"], ["s2", "tab-2"]] as const) {
      cdp.emit("Target.attachedToTarget", { sessionId: session, targetInfo: { type: "page", targetId: target } });
    }
    await settle();
    await settle();
    registry.grantGoogleSurface("google", "tab-1", "youtube");

    const answerTo = async (requestId: string, session: string, url: string) => {
      cdp.emit("Fetch.requestPaused", { requestId, frameId: `root-${session}`, request: { url } }, session);
      await settle();
      await settle();
      return cdp.sent.find((s) => s.params["requestId"] === requestId)?.method;
    };
    expect(await answerTo("r1", "s1", "https://www.youtube.com/")).toBe("Fetch.continueRequest");
    expect(await answerTo("r2", "s2", "https://www.youtube.com/")).toBe("Fetch.failRequest");
    expect(await answerTo("r3", "s1", "https://music.youtube.com/")).toBe("Fetch.failRequest");
    expect(await answerTo("r4", "s1", "https://www.google.com/search?q=x")).toBe("Fetch.failRequest");
    registry.revokeGoogleSurface("tab-1");
    expect(await answerTo("r5", "s1", "https://www.youtube.com/")).toBe("Fetch.failRequest");
    await watcher.stop();
  });
});
