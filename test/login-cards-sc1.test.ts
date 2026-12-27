/**
 * Card SC1 (23 December 2026): a step inside the owner's own take-over leaves no card behind.
 *
 * Three times that day on linuxbox: LinkedIn's "sign in with Google" box raised a second `login` card (accounts.google.com, "a password field is present on a
 * page that was not requested as a login page") while the first was open and the owner was signing in; the owner signed in, the first card closed, the keep-alive said
 * signed in, and the second stayed. wired and newyorker did the same with id.condenast.com. (a) While the owner has the profile, a login page the owner passes raises no
 * second login card; (b) a proof of sign-in closes every login card raised before it, as `auto` with the proof named, and nothing else.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { RegistryHoldState } from "../src/holds/state.ts";
import { finish } from "../src/keepalive/index.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

const BASE = new Date(2026, 11, 23, 15, 0, 0).getTime();
const LINKEDIN = "https://www.linkedin.com/login";
const GOOGLE = "https://accounts.google.com/v3/signin/identifier";

const PROFILES = [
  {
    id: "social-linkedin", class: "subs", cdp_port: 7751, domains: ["linkedin.com"], login_urls: ["https://www.linkedin.com/login*"],
    keepalive: { every: "3d", url: "https://www.linkedin.com/feed/", signed_in_when: 'role=button[name="Me"]', calibrated: true },
  },
  {
    id: "withsites", class: "subs", cdp_port: 7753, domains: ["withsites-site.org"], login_urls: ["https://withsites-site.org/login*"], keepalive: { every: "5d", url: "https://withsites-site.org/" },
    sites: [{ id: "one", domains: ["one-site.org"], keepalive: { every: "5d", url: "https://one-site.org/", calibrated: false } }],
  },
  { id: "wired", class: "subs", cdp_port: 7752, domains: ["wired.com"], login_urls: ["https://id.condenast.com/*"], keepalive: { every: "5d", url: "https://www.wired.com/" } },
];

function node() {
  const doc = baseConfig() as any;
  doc.profiles = [doc.profiles[0], ...PROFILES];
  const config = parseConfig(yaml(doc));
  const registry = new Registry({ config, store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  const state = new RegistryHoldState({ registry, busy: () => false });
  return { registry, state, config };
}

const raise = (n: ReturnType<typeof node>, url: string, during: "session" | "keepalive" | "operator" = "session", profile = "social-linkedin", kind: "login" | "captcha" = "login") =>
  n.registry.raiseChallenge({ profile, kind, url, reason: "a password field is present on a page that was not requested as a login page", during });
const open = (n: ReturnType<typeof node>, profile = "social-linkedin") => n.registry.store.openChallenges(profile);
const goodVisit = (n: ReturnType<typeof node>, profile = "social-linkedin", tookMs = 1500) =>
  finish(n.registry, n.registry.profile(profile)!, { result: "ok", url: "https://www.linkedin.com/feed/", title: "Feed", status: 200, challenge_id: null, took_ms: tookMs, message: "signed in" });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(BASE);
});
afterEach(() => vi.useRealTimers());

describe("(a) a login page he passes on the way is not a second wall", () => {
  it("raises no second login card while a live view is open and a login card is open, and says so once", () => {
    const n = node();
    const first = raise(n, LINKEDIN, "operator");
    n.registry.liveViewAttached("social-linkedin");
    vi.setSystemTime(BASE + 20_000);
    const second = raise(n, GOOGLE);
    expect(second.id).toBe(first.id);
    expect(open(n)).toHaveLength(1);
    expect(n.registry.status().events.filter((event) => event.type === "challenge.login_folded").map((event) => event.msg)).toEqual([
      `a login page (google.com) while the owner is signing in: ${first.id} answers for it; no second card`,
    ]);
  });

  it("also while a hand-off runs, and for two seconds of his view after he closed it, and not once he has been gone", () => {
    const n = node();
    raise(n, LINKEDIN, "operator");
    n.registry.setHandoff("social-linkedin", { pid: 1, startedAt: new Date().toISOString(), url: LINKEDIN, quit: async () => "quit", running: () => true });
    raise(n, GOOGLE);
    expect(open(n)).toHaveLength(1);
    n.registry.setHandoff("social-linkedin", null);
    n.registry.noteLiveView("social-linkedin");
    vi.setSystemTime(BASE + 60_000);
    raise(n, GOOGLE);
    expect(open(n)).toHaveLength(1);
    vi.setSystemTime(BASE + 3 * 60_000);
    raise(n, GOOGLE);
    expect(open(n).map((row) => row.url)).toEqual([LINKEDIN, GOOGLE]);
  });

  it("raises one as before when nobody is signing in: no live view, no hand-off", () => {
    const n = node();
    raise(n, LINKEDIN, "keepalive");
    raise(n, GOOGLE);
    expect(open(n)).toHaveLength(2);
  });

  it("raises one when no login card is open (a view alone is not a sign-in), and never folds a captcha or a block into a login card", () => {
    const n = node();
    n.registry.liveViewAttached("social-linkedin");
    expect(raise(n, GOOGLE).kind).toBe("login");
    expect(open(n)).toHaveLength(1);
    const captcha = raise(n, "https://www.linkedin.com/checkpoint/challenge", "session", "social-linkedin", "captcha");
    expect(captcha.kind).toBe("captcha");
    expect(open(n).map((row) => row.kind).sort()).toEqual(["captcha", "login"]);
  });

  it("is not absorbed by an open captcha card, nor by a rehearsal, and a rehearsal raised is its own card", () => {
    const n = node();
    n.registry.liveViewAttached("social-linkedin");
    raise(n, "https://www.linkedin.com/checkpoint/challenge", "session", "social-linkedin", "captcha");
    expect(raise(n, GOOGLE).kind).toBe("login");
    expect(open(n).map((row) => row.kind).sort()).toEqual(["captcha", "login"]);
    const m = node();
    m.registry.liveViewAttached("social-linkedin");
    const rehearsal = raise(m, LINKEDIN, "rehearsal" as never);
    const real = raise(m, GOOGLE);
    expect(real.id).not.toBe(rehearsal.id);
    // And a rehearsal login page is never folded into an open real card.
    const k = node();
    k.registry.liveViewAttached("social-linkedin");
    const card = raise(k, LINKEDIN, "operator");
    expect(raise(k, GOOGLE, "rehearsal" as never).id).not.toBe(card.id);
  });

  it("is per profile: another profile's open card and view fold nothing here", () => {
    const n = node();
    raise(n, "https://id.condenast.com/signin", "operator", "wired");
    n.registry.liveViewAttached("wired");
    raise(n, GOOGLE);
    expect(open(n, "social-linkedin")).toHaveLength(1);
    expect(open(n, "wired")).toHaveLength(1);
  });
});

describe("(b) a proof of sign-in closes the login cards raised before it", () => {
  it("a good keep-alive of the profile closes both, as auto with the proof named, and acknowledges nothing", () => {
    const n = node();
    const first = raise(n, LINKEDIN, "operator");
    const second = raise(n, GOOGLE, "keepalive");
    expect(open(n)).toHaveLength(2);
    vi.setSystemTime(BASE + 120_000);
    goodVisit(n);
    expect(open(n)).toEqual([]);
    for (const id of [first.id, second.id]) {
      const row = n.registry.store.challenge(id)!;
      expect(row.resolution, id).toBe("auto");
      expect(row.acknowledged_at ?? null, id).toBeNull();
    }
    expect(n.registry.status().events.filter((event) => event.type === "challenge.resolved" && event.msg.includes(second.id)).map((event) => event.msg)).toEqual([
      `${second.id} resolved auto after 120s: signed in: a keep-alive found it signed in`,
    ]);
  });

  it("only login cards: a captcha or a block stays", () => {
    const n = node();
    raise(n, LINKEDIN, "keepalive");
    raise(n, "https://www.linkedin.com/checkpoint/challenge", "keepalive", "social-linkedin", "captcha");
    vi.setSystemTime(BASE + 60_000);
    goodVisit(n);
    expect(open(n).map((row) => row.kind)).toEqual(["captcha"]);
  });

  it("only cards raised before the visit began; one raised during it stays", () => {
    const n = node();
    const before = raise(n, LINKEDIN, "keepalive");
    // The visit began at BASE + 61 s and ended at BASE + 62 s; a page it passed raised a card at 61.5 s.
    vi.setSystemTime(BASE + 61_500);
    const during = raise(n, GOOGLE, "keepalive");
    vi.setSystemTime(BASE + 62_000);
    goodVisit(n, "social-linkedin", 1_000);
    expect(n.registry.store.challenge(before.id)!.resolution).toBe("auto");
    expect(n.registry.store.challenge(during.id)!.resolved_at).toBeNull();
  });

  it("a site's own visit under the profile is not the profile's proof", () => {
    const n = node();
    raise(n, "https://withsites-site.org/login", "keepalive", "withsites");
    const profile = n.registry.profile("withsites")!;
    const site = (profile as any).sites[0];
    vi.setSystemTime(BASE + 60_000);
    finish(n.registry, profile, { result: "ok", url: "https://one-site.org/", title: "", status: 200, challenge_id: null, took_ms: 100, message: "ok", site });
    expect(open(n, "withsites")).toHaveLength(1);
    finish(n.registry, profile, { result: "ok", url: "https://withsites-site.org/", title: "", status: 200, challenge_id: null, took_ms: 100, message: "ok" });
    expect(open(n, "withsites")).toEqual([]);
  });

  it("not from another profile, not from a site's visit, and not on a result that is not ok", () => {
    const n = node();
    raise(n, "https://id.condenast.com/signin", "keepalive", "wired");
    raise(n, LINKEDIN, "keepalive");
    vi.setSystemTime(BASE + 60_000);
    goodVisit(n);
    expect(open(n)).toEqual([]);
    expect(open(n, "wired")).toHaveLength(1);
    finish(n.registry, n.registry.profile("wired")!, { result: "unknown", url: "https://www.wired.com/", title: "", status: 200, challenge_id: null, took_ms: 100, message: "not judged" });
    expect(open(n, "wired")).toHaveLength(1);
    finish(n.registry, n.registry.profile("wired")!, { result: "login_required", url: "https://id.condenast.com/", title: "", status: 200, challenge_id: null, took_ms: 100, message: "signed out" });
    expect(open(n, "wired")).toHaveLength(1);
  });
});

describe("the hold: a leftover card made the profile signed out, and a site just signed in was given away", () => {
  it("with the leftover, signedOut is true and signedIn false after the first card closes; with the proof it is the other way", () => {
    const n = node();
    const first = raise(n, LINKEDIN, "operator");
    n.registry.liveViewAttached("social-linkedin");
    n.registry.store.setKeepalive({ profile: "social-linkedin", mode: "interval", last_at: new Date(BASE - 3_600_000).toISOString(), last_result: "login_required", next_at: null, expires_at: null });
    // Without the fold, a second card (as on linuxbox at 15:05:37Z) is raised while the owner is signing in.
    const second = n.registry.raiseChallenge({ profile: "social-linkedin", kind: "login", url: GOOGLE, reason: "x", during: "session" });
    expect(second.id).toBe(first.id);
    vi.setSystemTime(BASE + 30_000);
    n.registry.resolveChallengeAs(first.id, "human");
    expect(n.state.signedOut("social-linkedin")).toBe(false);
    vi.setSystemTime(BASE + 60_000);
    goodVisit(n);
    expect(n.state.signedOut("social-linkedin")).toBe(false);
    expect(n.state.signedIn("social-linkedin", Date.now())).toBe(true);
  });

  it("and a leftover that did get through (his view closed before the page loaded) is closed by the proof, so signedOut is false and signedIn true", () => {
    const n = node();
    raise(n, LINKEDIN, "operator");
    vi.setSystemTime(BASE + 20_000);
    const leftover = raise(n, GOOGLE); // no view, no hand-off: a second card
    expect(open(n)).toHaveLength(2);
    vi.setSystemTime(BASE + 30_000);
    n.registry.store.resolveChallenge(open(n)[0]!.id, "human"); // the first closes with the owner's sign-in
    expect(n.state.signedOut("social-linkedin")).toBe(true); // the leftover alone says signed out
    vi.setSystemTime(BASE + 60_000);
    goodVisit(n);
    expect(n.registry.store.challenge(leftover.id)!.resolution).toBe("auto");
    expect(n.state.signedOut("social-linkedin")).toBe(false);
    expect(n.state.signedIn("social-linkedin", Date.now())).toBe(true);
  });
});
