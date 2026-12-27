/**
 * Card BB1 (23 December 2026): the Sign in button's address. `baltimorebanner`'s sign-in is a "Sign In" button on the site's own pages, with no
 * address of its own (read 23 December on the profile's own page, nothing typed: the markup holds `/my-account/` and a button; no login path),
 * and `login_urls` are patterns that call a page a wall, so the home page could not go there. `signin_url` is only somewhere to go.
 */
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { startHandoffFor } from "../src/api/actions.ts";
import type { ChromeSupervisor } from "../src/chrome/supervisor.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

const BANNER = {
  id: "baltimorebanner", class: "subs", cdp_port: 7722, domains: ["thebaltimorebanner.com", "thebanner.com"],
  login_urls: ["https://www.thebanner.com/login*", "https://www.thebanner.com/my-account/*"],
  keepalive: { every: "5d", url: "https://www.thebanner.com/baltimore/" },
};

function node(extra: object = {}) {
  const doc = baseConfig() as any;
  doc.profiles = [doc.profiles[0], { ...BANNER, ...extra }];
  const registry = new Registry({ config: parseConfig(yaml(doc)), store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  registry.attach({ profile: registry.profile("baltimorebanner"), state: "running", pid: 1, memMb: 1, browser: { isConnected: () => true }, crashLooped: false, on() {}, async start() {}, async stop() {}, async reset() {} } as unknown as ChromeSupervisor);
  return registry;
}
const signin = (registry: Registry) => registry.status().profiles.find((profile) => profile.id === "baltimorebanner")!.signin_url;
const launched = (urls: string[]) => (options: { url: string }) => {
  urls.push(options.url);
  return { pid: 1, startedAt: new Date().toISOString(), url: options.url, running: () => true, async quit() { return "quit" as const; } };
};

describe("the Sign in button's address", () => {
  it("is signin_url where the profile names one, and the first login_urls pattern without its star where it does not", () => {
    expect(signin(node({ signin_url: "https://www.thebanner.com/" }))).toBe("https://www.thebanner.com/");
    expect(signin(node())).toBe("https://www.thebanner.com/login");
  });

  it("is where the hand-off goes when the button names none", async () => {
    const named: string[] = [];
    await startHandoffFor(node({ signin_url: "https://www.thebanner.com/" }), "baltimorebanner", { start: launched(named) as never });
    expect(named).toEqual(["https://www.thebanner.com/"]);
    const pattern: string[] = [];
    await startHandoffFor(node(), "baltimorebanner", { start: launched(pattern) as never });
    expect(pattern).toEqual(["https://www.thebanner.com/login"]);
    const given: string[] = [];
    await startHandoffFor(node({ signin_url: "https://www.thebanner.com/" }), "baltimorebanner", { url: "https://x.test/other", start: launched(given) as never });
    expect(given).toEqual(["https://x.test/other"]);
  });

  it("is only an http(s) address", () => {
    expect(() => node({ signin_url: "javascript:alert(1)" })).toThrow();
    expect(() => node({ signin_url: "not an address" })).toThrow();
  });

  it("does not make the page a wall: login_urls still decide that", () => {
    const registry = node({ signin_url: "https://www.thebanner.com/" });
    const profile = registry.profile("baltimorebanner")!;
    expect(profile.class === "subs" && profile.login_urls).toEqual(BANNER.login_urls);
  });
});
