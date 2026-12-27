/**
 * Card G2d (worker three's rv18): no drift page from the Google search profile, the miss counted; and the sign-in
 * recipe's host check read from the element's own document right before each fill and the press.
 */
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { keepDrift } from "../src/consumers/googlong/fetch.ts";
import { typeAndPress } from "../src/recipes/google-search-sign-in.ts";
import type { EngineRecipe } from "../src/engines/index.ts";
import type { RecipeContext } from "../src/recipes/index.ts";
import type { Page } from "playwright-core";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const SEARCH = { id: "gsearch", class: "subs", cdp_port: 7741, login: "google", google_product: "search", domains: ["www.google.com"], grant_sessions: false };

describe("no drift page from the search profile (card G2d)", () => {
  let dir = "";
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  it("keeps none, says so with the recipe's id and nothing of the page, and keeps anon's as before", () => {
    dir = mkdtempSync(join(tmpdir(), "g2d-drift-"));
    const registry = new Registry({ config: parseConfig(configYaml((doc: any) => doc.profiles.push(SEARCH))), store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE, driftDir: dir });
    const page = "<html><body><a aria-label='Google Account: A Person (a@example.test)'>x</a></body></html>";
    keepDrift(registry, { id: "google", profile: "gsearch" } as unknown as EngineRecipe, page, "https://www.google.com/search");
    expect(readdirSync(dir)).toHaveLength(0);
    const said = registry.store.queryEvents({ profile: "gsearch", limit: 10 });
    expect(said.map((e) => e.type)).toEqual(["engine.drift_not_kept"]);
    expect(said[0]!.msg).toBe("google: its parser could not read the page, and no drift page is kept from the Google search profile");
    keepDrift(registry, { id: "google", profile: "anon" } as unknown as EngineRecipe, page, "https://www.google.com/search");
    expect(readdirSync(dir).length).toBeGreaterThan(0);
  });
});

describe("the host check on the element's own document (card G2d)", () => {
  /** A page whose address says Google's sign-in host, its box and Next in a document on `host`. */
  const fake = (host: string, opts: { nextHost?: string; leaveAfterFirstFill?: boolean } = {}) => {
    const typed: string[] = [];
    const clicks: number[] = [];
    const frame = {};
    let address = "https://accounts.google.com/v3/signin/identifier";
    const handle = (isBox: boolean) => {
      let value = "";
      return {
        ownerFrame: async () => frame,
        evaluate: async () => (isBox ? host : (opts.nextHost ?? host)),
        fill: async (v: string) => {
          typed.push(v);
          // The first fill short by a character, so a second attempt is made; the page then on another host.
          value = opts.leaveAfterFirstFill && typed.length === 1 ? v.slice(1) : v;
          if (opts.leaveAfterFirstFill) address = "https://elsewhere.example.test/login";
        },
        inputValue: async () => (isBox ? value : ""),
        focus: async () => {},
        click: async () => void clicks.push(1),
        dispose: async () => {},
      };
    };
    const box = handle(true);
    const next = handle(false);
    const page = {
      url: () => address,
      mainFrame: () => frame,
      // Card G2d: no frames, no iframes declared, for typeAndPress's challenge-frame re-check.
      frames: () => [frame],
      evaluate: async () => [],
      locator: (selector: string) => ({ first: () => ({ elementHandle: async () => (selector.includes("Next") ? next : box) }) }),
    } as unknown as Page;
    return { page, typed, clicks };
  };
  const context = { stepTimeoutMs: 1_000, focusStolen: () => {} } as unknown as RecipeContext;

  it("types nothing where the bound box sits in another host's document, though the page's address says Google", async () => {
    const { page, typed, clicks } = fake("elsewhere.example.test");
    expect(await typeAndPress(context, page, "input", "#identifierNext button", "someone@example.test", "email")).toEqual({ stop: "the email box is not in a document on Google's sign-in host" });
    expect(typed).toEqual([]);
    expect(clicks).toEqual([]);
  });
  it("types and presses once where the box is in a document on Google's sign-in host", async () => {
    const { page, typed, clicks } = fake("accounts.google.com");
    expect(await typeAndPress(context, page, "input", "#identifierNext button", "someone@example.test", "email")).toBeNull();
    expect(typed).toEqual(["someone@example.test"]);
    expect(clicks).toEqual([1]);
  });
  it("presses nothing where Google's Next sits in another host's document", async () => {
    const { page, typed, clicks } = fake("accounts.google.com", { nextHost: "elsewhere.example.test" });
    expect(await typeAndPress(context, page, "input", "#identifierNext button", "someone@example.test", "email")).toEqual({ stop: "Google's Next for the email is not in a document on Google's sign-in host" });
    expect(typed).toHaveLength(1);
    expect(clicks).toEqual([]);
  });
  it("makes no second fill where the page left Google's sign-in host after the first", async () => {
    const { page, typed, clicks } = fake("accounts.google.com", { leaveAfterFirstFill: true });
    expect(await typeAndPress(context, page, "input", "#identifierNext button", "someone@example.test", "email")).toEqual({ stop: "the page left Google's sign-in host while the email was being typed" });
    expect(typed).toHaveLength(1);
    expect(clicks).toEqual([]);
  });
});
