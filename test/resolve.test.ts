import { describe, expect, it } from "vitest";
import {
  domainMatches,
  hostKeys,
  isGoogleHost,
  resolveProfile,
  UnusableUrlError,
  type ProfileFacts,
} from "../src/policy/resolve.ts";

const PROFILES: ProfileFacts[] = [
  { id: "anon", class: "anon", domains: [], enabled: true },
  { id: "nytimes", class: "subs", domains: ["nytimes.com"], enabled: true },
  { id: "ft", class: "subs", domains: ["ft.com", "ftadviser.com"], enabled: true },
];

const resolve = (url: string) => resolveProfile(url, PROFILES);

describe("hostKeys", () => {
  it("gives the host, the host with its port, and the registrable domain", () => {
    expect(hostKeys("https://www.nytimes.com/section/world")).toMatchObject({
      host: "www.nytimes.com",
      host_port: "www.nytimes.com:443",
      registrable: "nytimes.com",
      is_ip: false,
    });
  });

  it("uses the explicit port when there is one", () => {
    expect(hostKeys("http://127.0.0.1:8101/account")).toMatchObject({
      host: "127.0.0.1",
      host_port: "127.0.0.1:8101",
      registrable: null,
      is_ip: true,
    });
  });

  it("rejects anything that is not http or https", () => {
    for (const url of ["about:blank", "file:///etc/passwd", "not a url", "ftp://x.example/"]) {
      expect(() => hostKeys(url), url).toThrow(UnusableUrlError);
    }
  });
});

describe("domainMatches", () => {
  it("covers a registrable domain and every subdomain under it", () => {
    for (const url of [
      "https://nytimes.com/",
      "https://www.nytimes.com/",
      "https://myaccount.nytimes.com/auth/login",
    ]) {
      expect(domainMatches("nytimes.com", hostKeys(url)), url).toBe(true);
    }
    expect(domainMatches("nytimes.com", hostKeys("https://nytimes.com.evil.test/"))).toBe(false);
    expect(domainMatches("nytimes.com", hostKeys("https://notnytimes.com/"))).toBe(false);
  });

  it("treats a bare IP as exact, since nothing sits under an address", () => {
    expect(domainMatches("127.0.0.1", hostKeys("http://127.0.0.1:8101/"))).toBe(true);
    expect(domainMatches("127.0.0.1", hostKeys("http://127.0.0.2:8101/"))).toBe(false);
  });

  it("treats a host:port literal as exact, port included", () => {
    // Two fixture servers on one loopback address are told apart only by port,
    // which is why this form exists.
    expect(domainMatches("127.0.0.1:8101", hostKeys("http://127.0.0.1:8101/x"))).toBe(true);
    expect(domainMatches("127.0.0.1:8101", hostKeys("http://127.0.0.1:8102/x"))).toBe(false);
  });

  it("falls back to the host when there is no registrable domain", () => {
    // tldts treats `localhost` as a public suffix, so a.localhost and
    // b.localhost are separate registrable domains.
    expect(domainMatches("a.localhost", hostKeys("http://a.localhost:8101/"))).toBe(true);
    expect(domainMatches("a.localhost", hostKeys("http://b.localhost:8101/"))).toBe(false);
  });
});

describe("isGoogleHost", () => {
  it("is true across Google's country domains, properties, and auth hosts", () => {
    for (const url of [
      "https://www.google.com/search?q=x",
      "https://google.co.uk/",
      "https://accounts.google.com/o/oauth2/auth",
      "https://www.youtube.com/watch?v=x",
      "https://mail.google.com/",
      "https://drive.google.com/",
      "https://oauth2.googleapis.com/token",
    ]) {
      expect(isGoogleHost(hostKeys(url)), url).toBe(true);
    }
  });

  it("is false for everything else", () => {
    for (const url of ["https://nytimes.com/", "https://notgoogle.com/", "http://127.0.0.1:8101/"]) {
      expect(isGoogleHost(hostKeys(url)), url).toBe(false);
    }
  });
});

describe("resolveProfile", () => {
  it("sends every Google domain to anon", () => {
    for (const url of [
      "https://www.google.com/search?q=x",
      "https://google.co.uk/",
      "https://www.youtube.com/",
      "https://mail.google.com/",
    ]) {
      expect(resolve(url), url).toMatchObject({ profile: "anon", reason: "google" });
    }
  });

  it("sends Google auth hosts to anon too, so no consumer can ask for them on subs", () => {
    // The SSO round trip reaches these hosts as a redirect, which is
    // enforcement's business. Resolution never hands one out.
    for (const url of [
      "https://accounts.google.com/signin",
      "https://oauth2.googleapis.com/token",
      "https://apis.google.com/js/api.js",
    ]) {
      expect(resolve(url), url).toMatchObject({ profile: "anon", reason: "google" });
    }
  });

  it("sends a claimed domain to the profile that claims it, subdomains included", () => {
    expect(resolve("https://www.nytimes.com/")).toMatchObject({
      profile: "nytimes",
      reason: "claimed",
    });
    expect(resolve("https://myaccount.nytimes.com/auth/login")).toMatchObject({
      profile: "nytimes",
    });
    expect(resolve("https://ftadviser.com/x")).toMatchObject({ profile: "ft" });
  });

  it("sends an unclaimed domain to anon", () => {
    expect(resolve("https://example.com/")).toMatchObject({ profile: "anon", reason: "default" });
    expect(resolve("http://127.0.0.1:9999/")).toMatchObject({ profile: "anon", reason: "default" });
  });

  it("puts Google ahead of a claim, even if a profile were to claim one", () => {
    const greedy: ProfileFacts[] = [
      { id: "anon", class: "anon", domains: [], enabled: true },
      { id: "greedy", class: "subs", domains: ["google.com", "youtube.com"], enabled: true },
    ];
    // The loader rejects such a config, but resolution does not rely on that.
    expect(resolveProfile("https://www.google.com/", greedy)).toMatchObject({
      profile: "anon",
      reason: "google",
    });
  });

  it("refuses to resolve a URL it cannot read", () => {
    expect(() => resolve("about:blank")).toThrow(UnusableUrlError);
  });
});

/**
 * **The dead zone, on the live shape.**
 *
 * `google` has a `runpod` site claiming `runpod.io`. Before this, that name was
 * in the CA's name constraints, treated as claimed by enforcement, and routed
 * by nobody — refused as claimed for `anon`, unreachable for `google`. Live on
 * the owner's machine since M22, and found only when M28 asked which of five
 * implementations of "what does this profile claim" was canonical.
 *
 * The argument was already in this file, about the field next door: *a
 * `domains` entry that parses, shows on the card, and routes nowhere is worse
 * than a refusal.* A **site** entry that does the same is that sentence one
 * field over.
 */
describe("a domain claimed by a site rather than by the profile", () => {
  const LIVE: ProfileFacts[] = [
    { id: "anon", class: "anon", domains: [], enabled: true },
    {
      id: "google",
      class: "subs",
      login: "google",
      domains: ["myaccount.google.com"],
      sites: [{ domains: ["runpod.io"] }],
      enabled: true,
    },
  ];

  it("routes to the profile whose site claims it", () => {
    const resolution = resolveProfile("https://www.runpod.io/console", LIVE);
    expect(resolution.profile, "a claimed name that routes nowhere").toBe("google");
    expect(resolution.reason).toBe("claimed");
  });

  it("routes the bare domain too", () => {
    expect(resolveProfile("https://runpod.io/", LIVE).profile).toBe("google");
  });

  /** And the account host, which goes through the Google branch and its own claim test. */
  it("still routes the profile's own account host", () => {
    expect(resolveProfile("https://myaccount.google.com/security", LIVE).profile).toBe("google");
  });

  /** A name nobody claims is still anonymous browsing, which is the service. */
  it("leaves an unclaimed name with anon", () => {
    expect(resolveProfile("https://example.invalid/", LIVE).profile).toBe("anon");
  });
});
