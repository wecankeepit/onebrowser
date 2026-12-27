/**
 * The parker stands off while a sign-in attempt runs (29 October 2026).
 *
 * On the Jewish Times the recipe's own navigation re-detected the wall it was
 * answering, the third sighting parked the profile's tabs at about:blank, and
 * the recipe "landed on blank". Here the attempt is held open while the wall is
 * seen again and again: nothing is parked until it ends, and a sighting after
 * it parks as before.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { loadRecipes } from "../src/recipes/index.ts";
import { PARK_AFTER } from "../src/policy/park.ts";
import { baseConfig, yaml, TEST_QUIET_FILE } from "./helpers.ts";

/** The attempt, held until the test lets it go. */
let release: () => void = () => {};
vi.mock("../src/recipes/run.ts", () => ({
  runRefresh: () =>
    new Promise((resolve) => {
      release = () => resolve({ ok: false, result: { ok: false, reason: "blocked", step: "answer", detail: "held by the test" } });
    }),
}));

await loadRecipes();

let registry: Registry;
let store: Store;
const navigated: string[] = [];

beforeEach(() => {
  navigated.length = 0;
  const doc = baseConfig() as { profiles: Array<Record<string, unknown>> };
  doc.profiles.push({
    id: "social-linkedin",
    class: "subs",
    cdp_port: 7714,
    domains: ["linkedin.com"],
    reachable_by_consumers: true,
    grant_sessions: false,
    login_urls: ["https://www.linkedin.com/login*"],
    sign_in: { recipe: "linkedin" },
    secrets: { account_email: "value:someone@example.com", account_password: "env:LINKEDIN_PASSWORD" },
  });
  store = new Store(":memory:");
  registry = new Registry({
    config: parseConfig(yaml(doc)),
    store,
    version: "0.1.0",
    startedAt: new Date(),
    bindAddress: "127.0.0.1",
    port: 7700,
    quietFile: TEST_QUIET_FILE,
    envMtime: () => 1000,
  });
  registry.attach({
    profile: registry.profile("social-linkedin"),
    state: "running",
    pid: 1,
    memMb: 1,
    browser: { isConnected: () => true },
    cdp: {
      send: async (method: string, params?: { url?: string }) => {
        if (method === "Target.getTargets") return { targetInfos: [{ targetId: "t1", type: "page", url: "https://www.linkedin.com/login" }] };
        if (method === "Target.attachToTarget") return { sessionId: "s1" };
        if (method === "Page.navigate") navigated.push(params!.url!);
        return {};
      },
    },
    crashLooped: false,
    on() {},
  } as never);
});

const wall = () =>
  registry.raiseChallenge({ profile: "social-linkedin", kind: "login", url: "https://www.linkedin.com/login", reason: "the login form", during: "keepalive" });
const count = (type: string) => store.recentEvents(200).filter((e) => e.type === type).length;
const turn = () => new Promise((r) => setTimeout(r, 20));

describe("a wall re-detected while its sign-in attempt runs", () => {
  it("parks nothing until the attempt ends, then parks at the next sighting as before", async () => {
    wall();
    expect(registry.signInRunning("social-linkedin")).toBe(true);
    // The recipe's own navigation, seeing the wall again: past the park-after count, twice over.
    for (let i = 0; i < PARK_AFTER * 2; i++) wall();
    await turn();
    expect(navigated, "the recipe's tabs are left where it put them").toEqual([]);
    expect(count("challenge.parked")).toBe(0);

    release();
    await vi.waitFor(() => expect(registry.signInRunning("social-linkedin")).toBe(false), { timeout: 5_000, interval: 5 });
    expect(count("challenge.sign_in_started")).toBe(1);

    wall();
    await vi.waitFor(() => expect(navigated).toEqual(["about:blank"]), { timeout: 5_000, interval: 5 });
    expect(count("challenge.parked")).toBe(1);
  });
});
