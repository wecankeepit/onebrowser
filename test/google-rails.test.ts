/**
 * M22's blanket rail, replaced by two narrower ones (3 October 2026).
 *
 * The owner withdrew "a `login: google` profile is never reachable by
 * consumers": one profile per site whoever asks, and sites signed in through
 * their Google account usable by node2bio. What the old rail protected is kept
 * in two pieces:
 *
 * 1. a consumer never gets the browser — a reachable `login: google` profile
 *    must say `grant_sessions: false`;
 * 2. a consumer never lands on a Google sign-in or account host — refused at
 *    the door, and by the fetch's own route when a redirect goes there (the
 *    redirect half is held end to end in fetch-page.e2e.test.ts).
 */
import { beforeEach, describe, expect, it } from "vitest";
import { ConfigError } from "../src/config/errors.ts";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { googleHostOf, runFetch } from "../src/consumers/googlong/fetch-page.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

/** The planned live shape: the Google account profile, reachable, with one site. */
function googleProfile(over: Record<string, unknown> = {}) {
  return {
    id: "google",
    class: "subs",
    cdp_port: 7717,
    login: "google",
    domains: ["myaccount.google.com"],
    enabled: true,
    reachable_by_consumers: true,
    grant_sessions: false,
    google_sso: { clear_session_after_takeover: false },
    sites: [
      {
        id: "familysearch",
        domains: ["familysearch.org"],
        login_urls: ["https://ident.familysearch.org/*"],
      },
    ],
    ...over,
  };
}

const yamlWith = (profile: Record<string, unknown>) =>
  configYaml((doc: any) => {
    doc.profiles.push(profile);
  });

function problems(yaml: string): string[] {
  try {
    parseConfig(yaml);
    return [];
  } catch (error) {
    if (error instanceof ConfigError) return error.problems.map((p) => `${p.path}: ${p.message}`);
    throw error;
  }
}

describe("rail 1: a reachable Google profile grants no sessions", () => {
  it("loads reachable with grant_sessions: false", () => {
    expect(problems(yamlWith(googleProfile()))).toEqual([]);
  });

  it("refuses reachable with grant_sessions left at its default, and says why", () => {
    const { grant_sessions: _omitted, ...withoutGrant } = googleProfile();
    const said = problems(yamlWith(withoutGrant));
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/^profiles\[\d+\]\.grant_sessions: /);
    expect(said[0]).toContain("a CDP session is the whole browser");
  });

  it("refuses reachable with grant_sessions: true", () => {
    expect(problems(yamlWith(googleProfile({ grant_sessions: true }))).join(" ")).toContain("grant_sessions: false");
  });

  it("does not touch a Google profile that is not reachable", () => {
    expect(problems(yamlWith(googleProfile({ reachable_by_consumers: false, grant_sessions: true })))).toEqual([]);
  });
});

describe("rail 2: a consumer fetch never lands on a Google sign-in or account host", () => {
  let registry: Registry;
  beforeEach(() => {
    registry = new Registry({
      config: parseConfig(yamlWith(googleProfile())),
      store: new Store(":memory:"),
      version: "0.1.0",
      startedAt: new Date(),
      bindAddress: "127.0.0.1",
      port: 7700,
      quietFile: TEST_QUIET_FILE,
    });
  });
  const code = (e: unknown) => (e as { error?: { code?: string } }).error?.code;
  const said = (e: unknown) => (e as { error?: { message?: string } }).error?.message ?? "";

  it("refuses accounts.google.com and myaccount.google.com on the reachable Google profile, naming the host", async () => {
    for (const url of ["https://accounts.google.com/ServiceLogin", "https://myaccount.google.com/"]) {
      const envelope = await runFetch(registry, { url, profile: "google" });
      expect(code(envelope), url).toBe("blocked_by_policy");
      expect(said(envelope), url).toContain(new URL(url).hostname);
    }
  });

  it("refuses them on the anonymous profile too: on any profile", async () => {
    const envelope = await runFetch(registry, { url: "https://accounts.google.com/", profile: "anonymous" });
    expect(code(envelope)).toBe("blocked_by_policy");
    expect(said(envelope)).toContain("accounts.google.com");
  });

  it("lets the profile's site through the door, as one of its claimed domains", async () => {
    // No browser here, so it gets as far as the profile not running — past policy.
    const envelope = await runFetch(registry, { url: "https://www.familysearch.org/tree/person", profile: "google" });
    expect(code(envelope)).not.toBe("blocked_by_policy");
  });

  it("refuses the site's own sign-in page, the way a profile's is refused", async () => {
    const envelope = await runFetch(registry, { url: "https://ident.familysearch.org/en/identity/login", profile: "google" });
    expect(code(envelope)).toBe("blocked_by_policy");
    expect(said(envelope)).toContain("sign-in page");
  });

  it("knows the hosts by name, and nothing else Google's", () => {
    expect(googleHostOf("https://accounts.google.com/o/oauth2/auth")).toBe("accounts.google.com");
    expect(googleHostOf("https://myaccount.google.com/")).toBe("myaccount.google.com");
    expect(googleHostOf("https://www.google.com/search?q=x")).toBeNull();
    expect(googleHostOf("https://www.familysearch.org/")).toBeNull();
    expect(googleHostOf("not a url")).toBeNull();
  });
});
