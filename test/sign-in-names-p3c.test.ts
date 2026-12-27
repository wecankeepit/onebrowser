/**
 * Card P3c (23 December 2026): a sign-in recipe whose names are not on this node. The run ends before the site is asked anything, which still spends
 * the lapse's one attempt (as it always has: a changed .env re-arms it). On a node whose names come another way than .env (the owner's keys from another node,
 * card NK1) nothing would re-arm it, so the record is marked and `secretsArrived` does.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { loadRecipes } from "../src/recipes/index.ts";
import { baseConfig, yaml, TEST_QUIET_FILE } from "./helpers.ts";

let step = "secrets";
let runs = 0;
vi.mock("../src/recipes/run.ts", () => ({
  runRefresh: async () => {
    runs += 1;
    return { ok: false, result: { ok: false, reason: "step_failed", step, detail: step === "secrets" ? "LINKEDIN_PASSWORD is not in .env" : "a code is wanted" } };
  },
}));

await loadRecipes();

const ID = "social-linkedin";
let registry: Registry;
let store: Store;

beforeEach(() => {
  step = "secrets";
  runs = 0;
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
  store = new Store(":memory:");
  // No credentials file on this node: nothing about .env can re-arm.
  registry = new Registry({ config: parseConfig(yaml(doc)), store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE, envMtime: () => null });
});

async function wall(): Promise<void> {
  registry.raiseChallenge({ profile: ID, kind: "login", url: "https://www.linkedin.com/login", reason: "the login form", during: "keepalive" });
  await vi.waitFor(() => expect(registry.signInRunning(ID)).toBe(false), { timeout: 5_000, interval: 5 });
}

describe("a sign-in recipe whose names are not on this node", () => {
  it("runs once for the lapse, and not again however often the wall is seen", async () => {
    await wall();
    await wall();
    await wall();
    expect(runs).toBe(1);
    expect(registry.signInAllowed(ID)).toBe(false);
  });

  it("may try once more when the names have arrived, on the wall still open, and then not again", async () => {
    await wall();
    registry.secretsArrived();
    step = "answer";
    await wall();
    await wall();
    expect(runs).toBe(2);
    expect(store.recentEvents(50).filter((e) => e.type === "challenge.sign_in_rearmed")).toHaveLength(1);
  });

  it("names arriving re-arm no attempt that did reach the site", async () => {
    step = "answer";
    await wall();
    registry.secretsArrived();
    await wall();
    expect(runs).toBe(1);
    expect(registry.signInAllowed(ID)).toBe(false);
  });

  it("his own sign-in clears it, so a later lapse has its one attempt", async () => {
    await wall();
    registry.resolveChallengeAs(store.openChallenges(ID)[0]!.id, "human");
    expect(registry.signInAllowed(ID)).toBe(true);
  });
});
