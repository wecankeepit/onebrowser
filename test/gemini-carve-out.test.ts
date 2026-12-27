/**
 * Gemini, the one Google product a profile may use as the owner, M33.
 *
 * The owner ruled on 5 October 2026 that driving gemini.google.com on their
 * Pro subscription is personal use; the manifesto's non-goal and the subs
 * Google-hosts rule are amended for that host alone. Gmail, Drive, Calendar
 * and YouTube stay out. So the tests are mostly about what stays refused: the
 * exception is one host, on one profile shape, and the loader holds the shape.
 */
import { describe, expect, it } from "vitest";
import { parseConfig, type ResolvedProfile } from "../src/config/load.ts";
import { decideNavigation, NO_DAEMON_ORIGIN, type EnforcedProfile } from "../src/policy/enforce.ts";
import type { ProfileFacts } from "../src/policy/resolve.ts";
import { configYaml } from "./helpers.ts";

const GEMINI = {
  id: "gemini",
  class: "subs",
  cdp_port: 7734,
  login: "google",
  google_product: "gemini",
  domains: ["gemini.google.com"],
};

const withProfile = (over: Record<string, unknown> = {}) =>
  configYaml((doc: any) => {
    doc.profiles.push({ ...GEMINI, ...over });
  });

describe("the loader", () => {
  it("accepts gemini.google.com on a login: google profile that says google_product: gemini", () => {
    const config = parseConfig(withProfile());
    const gemini = config.profiles.find((p) => p.id === "gemini") as ResolvedProfile & { google_product?: string };
    expect(gemini.google_product).toBe("gemini");
    expect(gemini.domains).toEqual(["gemini.google.com"]);
  });

  it("still refuses gemini.google.com on a profile that does not say so", () => {
    expect(() => parseConfig(withProfile({ google_product: undefined }))).toThrow(/Google host/);
  });

  it("refuses any other Google host on the gemini profile, alone or beside it", () => {
    expect(() => parseConfig(withProfile({ domains: ["mail.google.com"] }))).toThrow(/claims gemini.google.com and nothing else/);
    expect(() => parseConfig(withProfile({ domains: ["gemini.google.com", "youtube.com"] }))).toThrow(
      /claims gemini.google.com and nothing else/,
    );
    expect(() => parseConfig(withProfile({ domains: ["gemini.google.com", "example.com"] }))).toThrow(
      /claims gemini.google.com and nothing else/,
    );
  });

  it("refuses it unless the profile signs in with Google", () => {
    expect(() => parseConfig(withProfile({ login: "site" }))).toThrow(/login: google/);
  });

  it("refuses it on a profile a consumer can reach", () => {
    expect(() => parseConfig(withProfile({ reachable_by_consumers: true, grant_sessions: false }))).toThrow(
      /owner's alone/,
    );
  });

  it("refuses any value but gemini", () => {
    expect(() => parseConfig(withProfile({ google_product: "gmail" }))).toThrow();
  });
});

describe("enforcement", () => {
  const PROFILES: ProfileFacts[] = [
    { id: "anon", class: "anon", domains: [], enabled: true },
    { id: "gemini", class: "subs", domains: ["gemini.google.com"], enabled: true },
    { id: "nytimes", class: "subs", domains: ["nytimes.com"], enabled: true },
  ];
  const gemini: EnforcedProfile = {
    ...PROFILES[1]!,
    google_sso: { enabled: true },
    login: "google",
    google_product: "gemini",
  };
  const decide = (url: string, profile: EnforcedProfile) => decideNavigation(url, profile, PROFILES, NO_DAEMON_ORIGIN);

  it("opens gemini.google.com on the gemini profile", () => {
    expect(decide("https://gemini.google.com/app", gemini)).toMatchObject({ allowed: true, reason: "google_product" });
  });

  it("keeps every other Google product closed to it", () => {
    for (const url of [
      "https://mail.google.com/mail/u/0/",
      "https://drive.google.com/drive/my-drive",
      "https://calendar.google.com/",
      "https://www.youtube.com/",
      "https://www.google.com/search?q=x",
      "https://myaccount.google.com/",
    ]) {
      expect(decide(url, gemini), url).toMatchObject({ allowed: false, reason: "google_on_subs" });
    }
  });

  it("still lets it through Google's sign-in hosts, as any subs profile", () => {
    expect(decide("https://accounts.google.com/ServiceLogin", gemini)).toMatchObject({ allowed: true, reason: "sso" });
  });

  it("does not open Gemini on a subs profile without the flag, even a login: google one", () => {
    const other: EnforcedProfile = { ...PROFILES[2]!, google_sso: { enabled: true }, login: "google" };
    expect(decide("https://gemini.google.com/app", other)).toMatchObject({ allowed: false, reason: "google_on_subs" });
  });

  it("does not open Gemini on a flagged profile that has not claimed it", () => {
    const unclaimed: EnforcedProfile = { ...gemini, domains: [] };
    expect(decide("https://gemini.google.com/app", unclaimed)).toMatchObject({ allowed: false, reason: "google_on_subs" });
  });
});

describe("the profile the navigation watch builds", () => {
  it("carries google_product, so the watch and decideNavigation agree", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync("src/policy/navigation-watch.ts", "utf8");
    const built = source.slice(source.indexOf("#enforcedProfile(): EnforcedProfile {"));
    expect(built.slice(0, 1200)).toContain("google_product: this.#profile.google_product");
  });
});
