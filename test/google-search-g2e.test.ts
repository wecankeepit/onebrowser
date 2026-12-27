/**
 * Card G2e (worker three's rv19): outside the daemon, scripts/capture-page.mjs refuses the Google search profile
 * before it opens the store or any connection, and scripts/refresh-fixtures.mjs skips it; inside, the loader refuses
 * `feeds` on it.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { SEARCH_PROFILE_PRIVATE } from "../src/policy/google-domains.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { readAsOperator } from "../src/consumers/googlong/fetch-page.ts";
import { scriptEnv } from "./script-env.ts";

const SEARCH = { id: "gsearch", class: "subs", cdp_port: 7741, login: "google", google_product: "search", domains: ["www.google.com"], grant_sessions: false };

describe("scripts/capture-page.mjs (card G2e, P1)", () => {
  it("refuses the search profile before the store or any connection, and writes nothing", () => {
    const home = mkdtempSync(join(tmpdir(), "g2e-home-"));
    try {
      mkdirSync(join(home, ".config", "onebrowser"), { recursive: true });
      writeFileSync(join(home, ".config", "onebrowser", "profiles.yaml"), configYaml((doc: any) => doc.profiles.push(SEARCH)));
      const data = join(home, "data");
      const out = join(home, "out.html");
      // Only the refused profile is ever run here: any other would reach a real Chrome on its port.
      const run = spawnSync(process.execPath, ["scripts/capture-page.mjs", "https://www.google.com/", out, "gsearch"], {
        env: scriptEnv({ HOME: home, ONEBROWSER_DATA_DIR: data }),
        encoding: "utf8",
        timeout: 60_000,
      });
      expect(run.status).toBe(67);
      expect(run.stderr).toContain(`refused: ${SEARCH_PROFILE_PRIVATE}`);
      expect(existsSync(out)).toBe(false);
      // The store was never opened.
      expect(existsSync(join(data, "onebrowser.sqlite"))).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }, 90_000);
});

describe("scripts/refresh-fixtures.mjs (card G2e, low a)", () => {
  it("skips a recipe on the search profile before it connects", () => {
    const source = readFileSync("scripts/refresh-fixtures.mjs", "utf8");
    const check = source.indexOf("if (isSearchProfile(profile)) {");
    expect(check).toBeGreaterThan(0);
    expect(check).toBeLessThan(source.indexOf("chromium.connectOverCDP("));
    expect(source.slice(check, check + 300)).toContain("continue;");
  });
});

describe("the loader (card G2e, low b)", () => {
  it("refuses feeds on the search profile", () => {
    expect(() => parseConfig(configYaml((doc: any) => doc.profiles.push({ ...SEARCH, feeds: [{ url: "https://www.google.com/feed", source: "declared", every: "1h" }] })))).toThrow(/reads no feeds/);
  });
});

describe("the owner's own read and bmoreTGIF's sources (card G2f)", () => {
  it("readAsOperator refuses the search profile before anything opens, and reads elsewhere as before", async () => {
    const registry = new Registry({ config: parseConfig(configYaml((doc: any) => doc.profiles.push(SEARCH))), store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
    expect(await readAsOperator(registry, "gsearch", "https://www.google.com/", "load")).toMatchObject({ ok: false, error: { code: "blocked_by_policy", message: SEARCH_PROFILE_PRIVATE } });
    expect(registry.store.queryEvents({ profile: "gsearch", limit: 10 })).toEqual([]);
  });
  it("the loader refuses a bmoreTGIF source naming the search profile, by name", () => {
    const doc = (profile: string) =>
      configYaml((d: any) => {
        d.profiles.push(SEARCH);
        d.bmoretgif = { sources: [{ id: "g", label: "G", profile, url: "https://www.google.com/", kind: "page" }] };
      });
    expect(() => parseConfig(doc("gsearch"))).toThrow(/names "gsearch", the Google search profile, which serves the Google recipes alone/);
    expect(() => parseConfig(doc("anon"))).not.toThrow();
  });
});
