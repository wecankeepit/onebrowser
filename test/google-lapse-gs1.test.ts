/**
 * Card GS1 (23 December 2026): one site's own sign-in page is not the Google session's lapse.
 *
 * On linuxbox at 16:36:47Z RunPod's scheduled keep-alive met RunPod's own sign-in page (nobody had signed in to RunPod there); `googleLapseFor` made it "the Google
 * session has lapsed": a login card on `google`, and the hold went back to the mini. The profile's own keep-alive five minutes later was good, closed the card, and
 * made RunPod due at once, so it came again. Now, where the profile's own last check was good and nothing since says otherwise, a site's login wall is the site's own:
 * its row says signed out, no card is raised on the profile, nothing says the profile is signed out; and a good check closing a card does not make sites due.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { profileCheckGood } from "../src/challenge/lapse.ts";
import { RegistryHoldState } from "../src/holds/state.ts";
import { runKeepalive, finish } from "../src/keepalive/index.ts";
import { googleLapseFor, siteWallIsItsOwn } from "../src/keepalive/google-lapse.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

let page: { url: string };
vi.mock("../src/chrome/background-page.ts", () => ({
  openBackgroundPage: async () => ({
    on: () => undefined,
    goto: async () => ({ status: () => 200, headers: () => ({}) }),
    waitForTimeout: async () => undefined,
    url: () => page.url,
    title: async () => "Sign in",
    content: async () => '<html><body><form><input type="email"><input type="password"></form></body></html>',
    evaluate: async () => {
      throw new Error("not read in this test");
    },
    mainFrame: () => ({}),
    close: async () => undefined,
    locator: () => ({ first: () => ({ waitFor: async () => Promise.reject(new Error("absent")) }), count: async () => 0 }),
  }),
}));

const BASE = new Date(2026, 11, 23, 11, 0, 0).getTime();
const DAY = 24 * 3_600_000;
const GOOGLE = {
  id: "google", class: "subs", cdp_port: 7761, login: "google", domains: ["myaccount.google.com"], login_urls: ["https://accounts.google.com/*"],
  secrets: { account_email: "env:GS1_EMAIL" },
  keepalive: { every: "5d", url: "https://myaccount.google.com/" },
  sites: [{ id: "runpod", domains: ["runpod.io"], keepalive: { every: "5d", url: "https://console.runpod.io/", calibrated: false } }],
};
const OTHER = { id: "plainsub", class: "subs", cdp_port: 7762, domains: ["plain-site.org"], login_urls: ["https://plain-site.org/login*"], keepalive: { every: "5d", url: "https://plain-site.org/" } };

function node() {
  const doc = baseConfig() as any;
  doc.profiles = [doc.profiles[0], GOOGLE, OTHER];
  const config = parseConfig(yaml(doc));
  const registry = new Registry({ config, store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  const profile = registry.profile("google")!;
  vi.spyOn(registry, "ensureAwake").mockResolvedValue(undefined as never);
  vi.spyOn(registry, "supervisor").mockReturnValue({ state: "running", browser: { contexts: () => [{}], newContext: async () => ({}) } } as never);
  return { registry, store: registry.store, profile, site: profile.class === "subs" ? profile.sites[0]! : undefined, state: new RegistryHoldState({ registry, busy: () => false }) };
}
type Node = ReturnType<typeof node>;

const own = (n: Node, ms: number, result: "ok" | "login_required" | "unknown") => {
  vi.setSystemTime(ms);
  n.store.setKeepalive({ profile: "google", mode: "interval", last_at: new Date(ms).toISOString(), last_result: result, next_at: null, expires_at: null });
};
const siteRow = (n: Node) => n.store.siteKeepalive("google", "runpod");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(BASE);
  page = { url: "https://console.runpod.io/signup?redirect=%2F" };
});
afterEach(() => vi.useRealTimers());

describe("was the profile's own last check good", () => {
  it("is good after its own keep-alive said ok, or after its login card was closed as signed in", () => {
    const n = node();
    expect(profileCheckGood(n.store, n.profile)).toBe(false);
    own(n, BASE - 2 * DAY, "ok");
    expect(profileCheckGood(n.store, n.profile)).toBe(true);
    const m = node();
    const card = m.registry.raiseChallenge({ profile: "google", kind: "login", url: "https://accounts.google.com/", reason: "x", during: "operator" });
    expect(profileCheckGood(m.store, m.profile)).toBe(false);
    m.registry.resolveChallengeAs(card.id, "human");
    expect(profileCheckGood(m.store, m.profile)).toBe(true);
    const k = node();
    const auto = k.registry.raiseChallenge({ profile: "google", kind: "login", url: "https://accounts.google.com/", reason: "x", during: "keepalive" });
    k.registry.resolveChallengeAs(auto.id, "auto");
    expect(profileCheckGood(k.store, k.profile)).toBe(true);
  });

  it("is not good with no evidence, with only `unknown`, with an open login card, after a login_required, or when the lapse was abandoned", () => {
    const none = node();
    expect(profileCheckGood(none.store, none.profile)).toBe(false);
    own(none, BASE - DAY, "unknown");
    expect(profileCheckGood(none.store, none.profile)).toBe(false);
    const openCard = node();
    own(openCard, BASE - 2 * DAY, "ok");
    openCard.registry.raiseChallenge({ profile: "google", kind: "login", url: "https://accounts.google.com/", reason: "x", during: "keepalive" });
    expect(profileCheckGood(openCard.store, openCard.profile)).toBe(false);
    const out = node();
    own(out, BASE - DAY, "login_required");
    expect(profileCheckGood(out.store, out.profile)).toBe(false);
    // 19 to 20 December on the mini: the profile's own keep-alive login_required, its card abandoned a day later.
    const lapsed = node();
    own(lapsed, BASE - 4 * DAY, "login_required");
    const card = lapsed.registry.raiseChallenge({ profile: "google", kind: "login", url: "https://www.google.com/account/about/", reason: "x", during: "keepalive" });
    vi.setSystemTime(BASE - 3 * DAY);
    lapsed.store.resolveChallenge(card.id, "abandoned");
    expect(profileCheckGood(lapsed.store, lapsed.profile)).toBe(false);
  });

  it("is not good once a later card was abandoned, though a keep-alive said ok before it", () => {
    const n = node();
    own(n, BASE - 3 * DAY, "ok");
    vi.setSystemTime(BASE - 2 * DAY);
    const card = n.registry.raiseChallenge({ profile: "google", kind: "login", url: "https://accounts.google.com/", reason: "x", during: "operator" });
    vi.setSystemTime(BASE - DAY);
    n.store.resolveChallenge(card.id, "abandoned");
    expect(profileCheckGood(n.store, n.profile)).toBe(false);
  });

  it("is never good for a library pass's profile (its row is the pass's)", () => {
    const n = node();
    own(n, BASE - DAY, "ok");
    expect(profileCheckGood(n.store, { ...n.profile, refresh: { margin_ms: 1 } } as never)).toBe(false);
  });
});

describe("whose wall is it", () => {
  const RUNPOD = "https://console.runpod.io/signup?redirect=%2F";
  it("is the site's own where the profile's check was good and the visit ended on the site's page", () => {
    const n = node();
    own(n, BASE - DAY, "ok");
    expect(siteWallIsItsOwn(n.store, n.profile, n.site, "login", RUNPOD)).toBe(true);
  });

  it("is the Google session's where Google's own page is met in the visit, however good the check was", () => {
    const n = node();
    own(n, BASE - DAY, "ok");
    for (const url of ["https://accounts.google.com/v3/signin/identifier", "https://accounts.google.com/signin/v2/challenge/pwd", "https://www.google.com/account/about/"]) {
      expect(siteWallIsItsOwn(n.store, n.profile, n.site, "login", url)).toBe(false);
    }
  });

  it("is the Google session's (as before) where the profile has no good check: the 20 December case on the mini", () => {
    const n = node();
    own(n, BASE - 4 * DAY, "login_required");
    const card = n.registry.raiseChallenge({ profile: "google", kind: "login", url: "https://www.google.com/account/about/", reason: "x", during: "keepalive" });
    vi.setSystemTime(BASE - 3 * DAY);
    n.store.resolveChallenge(card.id, "abandoned");
    vi.setSystemTime(BASE);
    expect(siteWallIsItsOwn(n.store, n.profile, n.site, "login", RUNPOD)).toBe(false);
    expect(googleLapseFor(n.profile, n.site, "login")).not.toBeNull();
  });

  it("is nobody's but its own for a captcha, a profile of no shared session, and the profile's own visit", () => {
    const n = node();
    own(n, BASE - DAY, "ok");
    expect(siteWallIsItsOwn(n.store, n.profile, n.site, "captcha", RUNPOD)).toBe(false);
    expect(siteWallIsItsOwn(n.store, n.profile, undefined, "login", RUNPOD)).toBe(false);
    expect(siteWallIsItsOwn(n.store, n.registry.profile("plainsub")!, undefined, "login", "https://plain-site.org/login")).toBe(false);
    expect(siteWallIsItsOwn(n.store, n.profile, n.site, "login", "not a url")).toBe(false);
  });
});

describe("a site's keep-alive meeting its own sign-in page (the incident)", () => {
  it("says the site is signed out and raises nothing on the profile: no card, nothing signed out, the hold stays", async () => {
    const n = node();
    own(n, BASE - 2 * 3_600_000, "ok");
    vi.setSystemTime(BASE);
    const visit = await runKeepalive(n.registry, n.profile, { site: n.site!, settleMs: 0, random: () => 0.5 });
    expect(visit).toMatchObject({ result: "login_required", challenge_id: null });
    expect(n.store.openChallenges("google")).toEqual([]);
    expect(siteRow(n).last_result).toBe("login_required");
    // The profile's own row is as its own check left it.
    expect(n.store.keepalive("google").last_result).toBe("ok");
    expect(n.state.signedOut("google")).toBe(false);
    expect(n.registry.status().events.some((event) => /runpod's own sign-in page, and this profile's own last check was good/.test(event.msg))).toBe(true);
  });

  it("still raises the Google lapse where the profile has no good check, as it always did", async () => {
    const n = node();
    own(n, BASE - 4 * DAY, "login_required");
    const card = n.registry.raiseChallenge({ profile: "google", kind: "login", url: "https://www.google.com/account/about/", reason: "x", during: "keepalive" });
    vi.setSystemTime(BASE - 3 * DAY);
    n.store.resolveChallenge(card.id, "abandoned");
    vi.setSystemTime(BASE);
    const visit = await runKeepalive(n.registry, n.profile, { site: n.site!, settleMs: 0, random: () => 0.5 });
    expect(visit.challenge_id).not.toBeNull();
    const [open] = n.store.openChallenges("google");
    expect(open).toMatchObject({ kind: "login", title: "runpod signed out" });
  });

  it("still raises the Google lapse where Google's own page is met in the visit, though the check was good", async () => {
    const n = node();
    own(n, BASE - 2 * 3_600_000, "ok");
    vi.setSystemTime(BASE);
    page = { url: "https://accounts.google.com/v3/signin/identifier" };
    const visit = await runKeepalive(n.registry, n.profile, { site: n.site!, settleMs: 0, random: () => 0.5 });
    expect(visit.challenge_id).not.toBeNull();
    expect(n.store.openChallenges("google")).toHaveLength(1);
  });
});

describe("a good check of the profile's own does not make a signed-out site due at once", () => {
  it("leaves the site's next visit where its own schedule put it, when its keep-alive closes a card", () => {
    const n = node();
    const next = new Date(BASE + 4 * DAY).toISOString();
    n.store.setSiteKeepalive({ profile: "google", site: "runpod", last_at: new Date(BASE - 3_600_000).toISOString(), last_result: "login_required", next_at: next });
    vi.setSystemTime(BASE - 3_600_000);
    n.registry.raiseChallenge({ profile: "google", kind: "login", url: "https://myaccount.google.com/", reason: "x", during: "keepalive" });
    vi.setSystemTime(BASE);
    finish(n.registry, n.profile, { result: "ok", url: "https://myaccount.google.com/", title: "", status: 200, challenge_id: null, took_ms: 100, message: "signed in", random: () => 0.5 });
    expect(n.store.openChallenges("google")).toEqual([]);
    expect(siteRow(n).next_at).toBe(next);
  });

  it("still makes it due when he signs in himself (the hand-off's close)", () => {
    const n = node();
    const next = new Date(BASE + 4 * DAY).toISOString();
    n.store.setSiteKeepalive({ profile: "google", site: "runpod", last_at: new Date(BASE - 3_600_000).toISOString(), last_result: "login_required", next_at: next });
    const card = n.registry.raiseChallenge({ profile: "google", kind: "login", url: "https://myaccount.google.com/", reason: "x", during: "keepalive" });
    n.registry.resolveChallengeAs(card.id, "human");
    expect(Date.parse(siteRow(n).next_at!)).toBe(BASE);
  });
});
