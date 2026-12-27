/**
 * Card V7 (23 December 2026): an automatic attempt never makes a profile's FIRST sign-in on a node. Until the owner presses Sign in there, no
 * keep-alive, library pass or recipe starts and nothing rings; after the first success everything is as before. Nothing changes on the node a
 * profile lives on (`holds.prefer`), whatever its records say.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { KeepaliveScheduler } from "../src/keepalive/index.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { loadRecipes } from "../src/recipes/index.ts";
import { baseConfig, yaml, TEST_QUIET_FILE } from "./helpers.ts";

let runs: string[] = [];
let ok = false;
vi.mock("../src/recipes/run.ts", () => ({
  runRefresh: async (registry: Registry, profile: { id: string }) => {
    runs.push(profile.id);
    if (ok) registry.store.noteFirstSignIn(profile.id, "worked");
    return ok ? { ok: true, result: { ok: true } } : { ok: false, result: { ok: false, reason: "step_failed", step: "answer", detail: "a code is wanted" } };
  },
}));

await loadRecipes();

const LI = "social-linkedin";
const LOGIN = "https://www.linkedin.com/login";
const keepalive = (host: string) => ({ every: "3d", url: `https://${host}/`, signed_in_when: "text=Me", calibrated: true });
const PROFILES = [
  { id: LI, class: "subs", cdp_port: 7714, domains: ["linkedin.com"], login_urls: [`${LOGIN}*`], sign_in: { recipe: "linkedin" }, secrets: { account_email: "env:LINKEDIN_EMAIL", account_password: "env:LINKEDIN_PASSWORD" }, keepalive: keepalive("www.linkedin.com") },
  { id: "statnews", class: "subs", cdp_port: 7740, domains: ["statnews.com"], login_urls: ["https://www.statnews.com/login*"], keepalive: keepalive("www.statnews.com") },
  { id: "tapesearch", class: "subs", cdp_port: 7713, domains: ["tapesearch.com"], login: "google" },
  { id: "pgcmls", class: "subs", cdp_port: 7711, domains: ["pgcmls.info", "nytimes.com"], login_urls: ["https://pgcmls.info/login*"], refresh: { recipe: "pgcmls-nytimes", margin: "2h", params: { catalog_url: "https://pgcmls.info/", news_suite_url: "https://pgcmls.info/news" } }, secrets: { library_card: "env:A", library_password: "env:B", nyt_email: "env:C", nyt_password: "env:D" } },
];
const IDS = PROFILES.map((p) => p.id);

let store: Store;
function node(name: string, holds: object | null = {}): Registry {
  const doc = baseConfig() as any;
  doc.node = name;
  doc.profiles = [doc.profiles[0], ...PROFILES];
  if (holds) doc.holds = { enabled: true, identities: ["anon", ...IDS], prefer: Object.fromEntries(IDS.map((id) => [id, "mini"])), peers: ["mini", "linuxbox"], ...holds };
  store = new Store(":memory:");
  const registry = new Registry({ config: parseConfig(yaml(doc)), store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE, envMtime: () => null });
  return registry;
}
const types = () => store.recentEvents(100).map((e) => e.type);
const rang = () => types().filter((t) => t.startsWith("notify."));
const settle = async (registry: Registry, id: string) => {
  await vi.waitFor(() => expect(registry.signInRunning(id)).toBe(false), { timeout: 5_000, interval: 5 });
  await new Promise((resolve) => setTimeout(resolve, 20));
};
const wall = async (registry: Registry, during: "keepalive" | "operator", id = LI, url = LOGIN) => {
  registry.raiseChallenge({ profile: id, kind: "login", url, reason: "the login form", during });
  await settle(registry, id);
};
const card = (registry: Registry, id: string) => (registry.status().profiles.find((p) => p.id === id) as { first_sign_in?: string }).first_sign_in;
/** Every profile's scheduled run is long past due. */
const due = () => IDS.forEach((id) => store.setKeepalive({ profile: id, mode: id === "pgcmls" ? "recipe" : "interval", last_at: null, last_result: null, next_at: "2026-01-01T00:00:00.000Z", expires_at: null }));
const dueStill = () => IDS.filter((id) => store.keepalive(id).next_at === "2026-01-01T00:00:00.000Z");

beforeEach(() => {
  runs = [];
  ok = false;
});

describe("a profile nobody has signed in on this node", () => {
  it("starts no recipe and rings nothing for a login wall it meets by itself, and its card says it waits", async () => {
    const registry = node("linuxbox");
    expect(card(registry, LI)).toBe("waiting");
    await wall(registry, "keepalive");
    await wall(registry, "keepalive");
    expect(runs).toEqual([]);
    expect(rang()).toEqual([]);
    expect(types()).toContain("challenge.first_sign_in_waits");
    expect(store.signInAttempt(LI)).toBeNull();
  });

  it("is passed over by the scheduler: no visit and no library pass", async () => {
    const registry = node("linuxbox");
    due();
    await new KeepaliveScheduler({ registry, logger: { info() {}, warn() {}, error() {}, debug() {}, child: () => ({}) } as never }).tick();
    expect(runs).toEqual([]);
    expect(dueStill()).toEqual(IDS);
    expect(types()).not.toContain("keepalive.skipped");
  });

  it("names that arrive start nothing", async () => {
    const registry = node("linuxbox");
    await wall(registry, "keepalive");
    registry.secretsArrived();
    await wall(registry, "keepalive");
    expect(runs).toEqual([]);
  });

  it("his press runs the recipe once, also where a wall is open already", async () => {
    const registry = node("linuxbox");
    expect(registry.signInWillAttempt(LI)).toBe(true);
    await wall(registry, "operator");
    expect(runs).toEqual([LI]);
    const other = node("linuxbox");
    runs = [];
    await wall(other, "keepalive");
    expect(runs).toEqual([]);
    ok = true;
    await wall(other, "operator");
    expect(runs).toEqual([LI]);
    expect(card(other, LI)).toBeUndefined();
  });

  it("after a press that failed, nothing types by itself, even when names arrive", async () => {
    const registry = node("linuxbox");
    await wall(registry, "operator");
    store.noteSignInFailure(LI, "names missing");
    store.clearSignInAttempt(LI);
    await wall(registry, "keepalive");
    expect(runs).toEqual([LI]);
    expect(registry.firstSignInUnproven(LI)).toBe(true);
  });

  it("after the first success a lapse is as before: the recipe has its one try", async () => {
    const registry = node("linuxbox");
    ok = true;
    await wall(registry, "operator");
    for (const open of store.openChallenges(LI)) registry.resolveChallengeAs(open.id, "auto");
    await wall(registry, "keepalive");
    expect(runs).toEqual([LI, LI]);
  });

  it("a site signed in by hand: his press lets the visits run, and his word that it's done says it worked", async () => {
    const registry = node("linuxbox");
    expect(registry.firstSignInWaits("statnews")).toBe(true);
    await wall(registry, "operator", "statnews", "https://www.statnews.com/login");
    expect(registry.firstSignInWaits("statnews")).toBe(false);
    expect(registry.firstSignInUnproven("statnews")).toBe(true);
    registry.resolveChallengeAs(store.openChallenges("statnews")[0]!.id, "human");
    expect(registry.firstSignInUnproven("statnews")).toBe(false);
  });

  it("a library pass waits for its first success, not for a press alone, and the other node's adopted pass is none", async () => {
    const registry = node("linuxbox");
    store.noteFirstSignIn("pgcmls", "pressed");
    store.setKeepalive({ profile: "pgcmls", mode: "recipe", last_at: new Date().toISOString(), last_result: "ok", next_at: null, expires_at: null });
    expect(registry.firstSignInWaits("pgcmls")).toBe(true);
    store.noteFirstSignIn("pgcmls", "worked");
    expect(registry.firstSignInWaits("pgcmls")).toBe(false);
  });

  it("says nothing on a profile the daemon does nothing with by itself", () => {
    expect(card(node("linuxbox"), "tapesearch")).toBeUndefined();
  });

  it("an older record counts: this node's own last keep-alive said signed in", () => {
    const registry = node("linuxbox");
    store.setKeepalive({ profile: "statnews", mode: "interval", last_at: "2026-12-01T00:00:00.000Z", last_result: "ok", next_at: null, expires_at: null });
    expect(registry.firstSignInWaits("statnews")).toBe(false);
  });
});

describe("on the node a profile lives on nothing changes", () => {
  const cases: [string, () => Registry][] = [
    ["the mini under a hold, with no record at all", () => node("mini")],
    ["the mini with holds off", () => node("mini", null)],
    ["the mini with the profiles in no hold", () => node("mini", { identities: ["anon"], prefer: { anon: "mini" } })],
  ];
  it.each(cases)("%s", async (_name, make) => {
    const registry = make();
    for (const id of IDS) {
      expect(card(registry, id)).toBeUndefined();
      expect(registry.firstSignInUnproven(id)).toBe(false);
      store.setKeepalive({ profile: id, mode: "interval", last_at: "2026-09-01T00:00:00.000Z", last_result: "login_required", next_at: null, expires_at: null });
      expect(registry.firstSignInWaits(id)).toBe(false);
    }
    await wall(registry, "keepalive");
    expect(runs).toEqual([LI]);
    expect(types()).toContain("challenge.sign_in_started");
    expect(types()).not.toContain("challenge.first_sign_in_waits");
  });
});
