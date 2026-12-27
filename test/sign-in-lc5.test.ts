import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry, SIGN_IN_AGAIN_MS } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { loadRecipes, type RefreshResult } from "../src/recipes/index.ts";
import { baseConfig, yaml, TEST_QUIET_FILE } from "./helpers.ts";

const CUT = "page.goto: net::ERR_CONNECTION_TIMED_OUT at https://www.linkedin.com/";
/** What each run answers, in turn; the last one again after that. */
let answers: Array<{ untyped?: true; ok?: true; detail?: string }> = [];
let runs = 0;
vi.mock("../src/recipes/run.ts", async (original) => ({
  ...(await original<typeof import("../src/recipes/run.ts")>()),
  runRefresh: async () => {
    const answer = answers[Math.min(runs, answers.length - 1)]!;
    runs += 1;
    if (answer.ok) return { ok: true, result: { ok: true, detail: "signed in" } };
    return { ok: false, result: { ok: false, reason: "step_failed", step: "check", detail: answer.detail ?? CUT }, ...(answer.untyped ? { untyped: true } : {}) };
  },
}));
const { typedNothing } = await import("../src/recipes/run.ts");

await loadRecipes();

let ID = "social-linkedin";
const BASE = new Date(2026, 11, 23, 12, 0, 0).getTime();
let registry: Registry;
let store: Store;
let envMtime = 1000;

function daemon(database = new Store(":memory:")): void {
  const doc = baseConfig() as { profiles: Array<Record<string, unknown>> };
  doc.profiles.push({
    id: ID,
    class: "subs",
    cdp_port: 7714,
    domains: ["linkedin.com"],
    login_urls: ["https://www.linkedin.com/login*"],
    sign_in: { recipe: "linkedin" },
    secrets: { account_email: "env:LINKEDIN_EMAIL", account_password: "env:LINKEDIN_PASSWORD" },
  });
  // The one recipe with a day's cap, which only the Google search profile may use.
  doc.profiles.push({ id: "gsearch", class: "subs", cdp_port: 7741, login: "google", google_product: "search", domains: ["www.google.com"], grant_sessions: false, sign_in: { recipe: "google-search-sign-in" }, secrets: { account_email: "env:G_EMAIL", account_password: "env:G_PASSWORD" } });
  (doc as Record<string, any>)["defaults"] = { ...((doc as Record<string, any>)["defaults"] ?? {}), google_search_profile: "gsearch" };
  store = database;
  registry = new Registry({ config: parseConfig(yaml(doc)), store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE, envMtime: () => envMtime, signInValues: { resolve: async () => "made-up" } });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: BASE });
  answers = [{ untyped: true }];
  runs = 0;
  envMtime = 1000;
  ID = "social-linkedin";
  daemon();
});
afterEach(() => vi.useRealTimers());

/** The wall is seen `minutes` after the start. */
async function wall(minutes: number): Promise<void> {
  vi.setSystemTime(BASE + minutes * 60_000);
  registry.raiseChallenge({ profile: ID, kind: "login", url: ID === "gsearch" ? "https://accounts.google.com/signin" : "https://www.linkedin.com/login", reason: "the login form", during: "keepalive" });
  await vi.waitFor(() => expect(registry.signInRunning(ID)).toBe(false), { timeout: 5_000, interval: 5 });
}
const started = () => store.queryEvents({ profile: ID, type: "challenge.sign_in_started", limit: 50 }).map((e) => e.msg);

describe("a first attempt that failed on the network with nothing typed", () => {
  it("is followed by one more, not before a quarter of an hour, and never by a third", async () => {
    await wall(0);
    await wall(1);
    await wall(14);
    expect(runs).toBe(1);
    await wall(15);
    expect(runs).toBe(2);
    for (const minute of [16, 31, 60, 600, 3000]) await wall(minute);
    expect(runs).toBe(2);
    expect(registry.signInAllowed(ID)).toBe(false);
    expect(started()).toHaveLength(2);
    expect(started().filter((msg) => msg.includes("once more"))).toHaveLength(1);
  });

  it("says so where the owner reads why the sign-in stopped, and no longer after the second", async () => {
    await wall(0);
    expect(store.signInAttempt(ID)!.detail).toBe(`the connection failed before any page came and nothing was typed, so one more attempt follows: ${CUT}`);
    await wall(20);
    expect(store.signInAttempt(ID)!.detail).not.toMatch(/one more attempt follows/);
  });

  it("the second that works ends the lapse, and the next lapse starts afresh", async () => {
    answers = [{ untyped: true }, { ok: true }, { untyped: true }];
    await wall(0);
    await wall(20);
    expect(store.signInAttempt(ID)).toBeNull();
    for (const open of store.openChallenges(ID)) registry.resolveChallengeAs(open.id, "auto", "signed in");
    await wall(600);
    await wall(620);
    await wall(640);
    expect(runs).toBe(4);
  });

  it("the memory survives a restart, before the second attempt and after it", async () => {
    await wall(0);
    daemon(store);
    await wall(20);
    expect(runs).toBe(2);
    daemon(store);
    await wall(60);
    expect(runs).toBe(2);
  });

  it("no second attempt while the owner is at the page himself", async () => {
    await wall(0);
    const watching = vi.spyOn(registry, "hasLiveView").mockReturnValue(true);
    await wall(20);
    expect(runs).toBe(1);
    watching.mockRestore();
    await wall(21);
    expect(runs).toBe(2);
  });

  it("counts in the day's cap like any other: a recipe with one a day gets no second that day", async () => {
    ID = "gsearch";
    await wall(0);
    await wall(20);
    expect(runs).toBe(1);
    expect(registry.signInAllowed(ID)).toBe(true);
    await wall(24 * 60 + 1);
    expect(runs).toBe(2);
  });

  it("a daemon that died in the second attempt has none left", async () => {
    await wall(0);
    vi.setSystemTime(BASE + 20 * 60_000);
    store.recordSignInAttempt(ID, envMtime, new Date());
    await wall(60);
    expect(runs).toBe(1);
  });
});

describe("in doubt, none", () => {
  it("a failure with no such proof spends the lapse's one attempt, as before", async () => {
    answers = [{}];
    await wall(0);
    await wall(20);
    expect(runs).toBe(1);
  });

  const failed = (detail: string, reason: "step_failed" | "login_required" = "step_failed"): RefreshResult => ({ ok: false, reason, step: "check", detail }) as RefreshResult;

  it("nothing was typed only where no site had answered the run's one tab, and the failure was the network's", () => {
    for (const word of ["ERR_NAME_NOT_RESOLVED", "ERR_INTERNET_DISCONNECTED", "ERR_CONNECTION_RESET", "ERR_CONNECTION_REFUSED", "ERR_TIMED_OUT", "ERR_NETWORK_CHANGED"]) {
      expect(typedNothing(failed(`page.goto: net::${word} at https://a.example/`), false, 1), word).toBe(true);
      expect(typedNothing(failed(`page.goto: net::${word} at https://a.example/`), true, 1), word).toBe(false);
      expect(typedNothing(failed(`page.goto: net::${word} at https://a.example/`), false, 2), word).toBe(false);
    }
    expect(typedNothing(failed("page.goto: Timeout 30000ms exceeded.\nCall log:"), false, 1)).toBe(true);
    for (const detail of ["locator.fill: Timeout 30000ms exceeded.", "page.goto: net::ERR_CERT_DATE_INVALID at https://a.example/", "page.goto: net::ERR_ABORTED; maybe frame was detached?", "the recipe did not finish within 180s", "the password field holds 3 characters"]) {
      expect(typedNothing(failed(detail), false, 1), detail).toBe(false);
    }
    expect(typedNothing(failed("page.goto: net::ERR_CONNECTION_RESET", "login_required"), false, 1)).toBe(false);
    expect(typedNothing({ ok: true, detail: "net::ERR_CONNECTION_RESET" }, false, 1)).toBe(false);
  });

  it("a quarter of an hour", () => expect(SIGN_IN_AGAIN_MS).toBe(900_000));
});
