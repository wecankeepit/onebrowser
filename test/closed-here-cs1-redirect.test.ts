/**
 * Card CS1: a keep-alive visit that is sent on to a site this machine does not open is recorded as blocked, and never as the wall of that site's sign-in page, not even where
 * that sign-in address is among the profile's own `login_urls`. The page is a stand-in: its navigation fails the way Chrome's does when the watch refuses a request.
 */
import { describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { runKeepalive } from "../src/keepalive/index.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

const SENT_TO = "https://www.nytimes.com/login?next=1";
vi.mock("../src/chrome/background-page.ts", () => ({
  openBackgroundPage: async () => {
    let failed: ((request: unknown) => void) | null = null;
    const main = {};
    return {
      on: (name: string, fn: (request: unknown) => void) => void (name === "requestfailed" && (failed = fn)),
      goto: async () => {
        failed?.({ isNavigationRequest: () => true, frame: () => main, failure: () => ({ errorText: "net::ERR_BLOCKED_BY_CLIENT" }), url: () => SENT_TO });
        throw new Error("net::ERR_BLOCKED_BY_CLIENT");
      },
      mainFrame: () => main,
      close: async () => undefined,
    };
  },
}));

function node(closed: boolean) {
  const doc = baseConfig() as any;
  doc.profiles = [
    doc.profiles[0],
    { id: "plainsub", class: "subs", cdp_port: 7762, domains: ["plain-site.org"], login_urls: ["https://www.nytimes.com/login*"], keepalive: { every: "5d", url: "https://plain-site.org/" }, ...(closed ? { sites_closed_here: ["nytimes.com"] } : {}) },
  ];
  const registry = new Registry({ config: parseConfig(yaml(doc)), store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  vi.spyOn(registry, "ensureAwake").mockResolvedValue(undefined as never);
  vi.spyOn(registry, "supervisor").mockReturnValue({ state: "running", browser: { contexts: () => [{}], newContext: async () => ({}) } } as never);
  const raised = vi.spyOn(registry, "raiseChallenge");
  return { registry, raised };
}

describe("a keep-alive visit sent on to a closed site", () => {
  it("R1: is an error that says it was blocked by the config; no wall, no card", async () => {
    const n = node(true);
    const visit = await runKeepalive(n.registry, n.registry.profile("plainsub")!, { settleMs: 0, random: () => 0.5 });
    expect(visit.result).toBe("error");
    expect(n.registry.events.map((e) => e.msg).join("\n")).toMatch(/blocked: the visit was redirected to https:\/\/www\.nytimes\.com\/login.*sites_closed_here/);
    expect(visit.challenge_id).toBeNull();
    expect(n.raised).not.toHaveBeenCalled();
  });

  it("R2: without the line, the same redirect to the profile's own sign-in address is the wall it always was", async () => {
    const n = node(false);
    const visit = await runKeepalive(n.registry, n.registry.profile("plainsub")!, { settleMs: 0, random: () => 0.5 });
    expect(visit.result).toBe("login_required");
    expect(n.raised).toHaveBeenCalledTimes(1);
  });
});
