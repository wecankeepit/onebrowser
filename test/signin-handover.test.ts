/**
 * One tab for a sign-in, and the live view on the right one.
 *
 * Measured on social-facebook, 3 October 2026: each press of Sign in opened a
 * fresh login tab and raised the challenge on it; the recipe handed over at
 * /two_step_verification/ in a tab of its own; the live view opened on a blank
 * login page; and three tabs titled "Facebook" could not be told apart.
 */
import { describe, expect, it } from "vitest";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { samePage, signInPage } from "../src/api/signin-tab.ts";
import { chooseTab, isIdlePlaceholder } from "../src/api/live-view.ts";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const LOGIN = "https://www.facebook.com/login/";
const TWO_STEP = "https://www.facebook.com/two_step_verification/authentication/?encrypted_context=x";

function fakeBrowser(open: string[]) {
  const created: string[] = [];
  const pageAt = (url: string) => {
    let here = url;
    return {
      url: () => here,
      isClosed: () => false,
      goto: async (to: string) => {
        here = to;
      },
    } as unknown as Page;
  };
  const pages = open.map(pageAt);
  const context = {
    pages: () => pages,
    newCDPSession: async () => ({ send: async () => ({ targetInfo: { targetId: "T-new" } }), detach: async () => {} }),
    waitForEvent: () => new Promise(() => {}),
  } as unknown as BrowserContext;
  const browser = {
    newBrowserCDPSession: async () => ({
      send: async (method: string) => {
        if (method === "Target.createTarget") {
          created.push("tab");
          pages.push(pageAt("about:blank"));
          return { targetId: "T-new" };
        }
        return {};
      },
      detach: async () => {},
    }),
  } as unknown as Browser;
  return { browser, context, created, pages };
}

describe("which tab an owner's sign-in uses", () => {
  it("opens none when the profile's recipe is about to try: its tab is the one that matters", async () => {
    const f = fakeBrowser([]);
    const chosen = await signInPage(f.browser, f.context, LOGIN, true);
    expect(chosen.tab).toBe("none");
    expect(f.created).toEqual([]);
  });

  it("reuses a tab already on the page, so a second press leaves one tab, not two", async () => {
    const f = fakeBrowser([`${LOGIN}?next=%2F`]);
    const chosen = await signInPage(f.browser, f.context, LOGIN, false);
    expect(chosen.tab).toBe("reused");
    expect(f.created).toEqual([]);
  });

  it("opens one in the background only when there is none", async () => {
    const f = fakeBrowser(["https://www.facebook.com/"]);
    const chosen = await signInPage(f.browser, f.context, LOGIN, false);
    expect(chosen.tab).toBe("opened");
    expect(f.created).toEqual(["tab"]);
    expect(chosen.page!.url()).toBe(LOGIN);
  });

  it("calls a page the same page by host and path, whatever query a site adds", () => {
    expect(samePage(`${LOGIN}?next=x`, LOGIN)).toBe(true);
    expect(samePage(TWO_STEP, LOGIN)).toBe(false);
    expect(samePage("https://m.facebook.com/login/", LOGIN)).toBe(false);
  });
});

describe("a recipe handing over", () => {
  const registry = () => {
    const store = new Store(":memory:");
    const r = new Registry({
      config: parseConfig(configYaml()),
      store,
      version: "0.1.0",
      startedAt: new Date(),
      bindAddress: "127.0.0.1",
      port: 7700,
      quietFile: TEST_QUIET_FILE,
    });
    return { r, store };
  };

  it("points the challenge at the page it stopped on, and says so", () => {
    const { r, store } = registry();
    const challenge = r.raiseChallenge({ profile: "nytimes", kind: "login", url: LOGIN, title: "Sign in", reason: "asked", during: "operator" });
    r.noteHandover(challenge.id, { ok: false, reason: "login_required", step: "answer", detail: "two-step", url: TWO_STEP });
    expect(store.challenge(challenge.id)!.url).toBe(TWO_STEP);
    expect(store.recentEvents(20).map((e) => e.type)).toContain("challenge.repointed");
  });

  it("leaves it alone for a success, a result with no page, or a challenge already closed", () => {
    const { r, store } = registry();
    const challenge = r.raiseChallenge({ profile: "nytimes", kind: "login", url: LOGIN, title: "Sign in", reason: "asked", during: "operator" });
    r.noteHandover(challenge.id, { ok: true, detail: "signed in" });
    r.noteHandover(challenge.id, { ok: false, reason: "login_required", step: "answer", detail: "no url" });
    expect(store.challenge(challenge.id)!.url).toBe(LOGIN);
    r.resolveChallengeAs(challenge.id, "human");
    r.noteHandover(challenge.id, { ok: false, reason: "login_required", step: "answer", detail: "late", url: TWO_STEP });
    expect(store.challenge(challenge.id)!.url).toBe(LOGIN);
  });
});

describe("the tab a viewer opens on", () => {
  const tab = (target_id: string, url: string) => ({ target_id, url, title: "Facebook", active: false });
  const never = () => 0;

  it("is the challenge's page when the recorded address is redacted and the tab's is not", () => {
    const tabs = [tab("login", `${LOGIN}?next=x`), tab("two-step", `${TWO_STEP}&nonce=real`)];
    expect(chooseTab(tabs, TWO_STEP.replace("encrypted_context=x", "encrypted_context=REDACTED"), never)?.target_id).toBe("two-step");
  });

  it("prefers an exact address, and falls back to the most recently navigated", () => {
    const tabs = [tab("a", LOGIN), tab("b", TWO_STEP)];
    expect(chooseTab(tabs, LOGIN, never)?.target_id).toBe("a");
    expect(chooseTab(tabs, null, (id) => (id === "b" ? 2 : 1))?.target_id).toBe("b");
  });
});

describe("a view already open when the sign-in hands over", () => {
  it("is told, for its profile, and stops being told once it unsubscribes", () => {
    const store = new Store(":memory:");
    const r = new Registry({
      config: parseConfig(configYaml()),
      store,
      version: "0.1.0",
      startedAt: new Date(),
      bindAddress: "127.0.0.1",
      port: 7700,
      quietFile: TEST_QUIET_FILE,
    });
    const heard: [string, string][] = [];
    const unsubscribe = r.onChallengeRepointed((profile, url) => heard.push([profile, url]));
    const first = r.raiseChallenge({ profile: "nytimes", kind: "login", url: LOGIN, title: "Sign in", reason: "asked", during: "operator" });
    r.noteHandover(first.id, { ok: false, reason: "login_required", step: "answer", detail: "x", url: TWO_STEP });
    expect(heard).toEqual([["nytimes", TWO_STEP]]);

    unsubscribe();
    r.resolveChallengeAs(first.id, "human");
    const second = r.raiseChallenge({ profile: "nytimes", kind: "login", url: LOGIN, title: "Sign in", reason: "asked", during: "operator" });
    r.noteHandover(second.id, { ok: false, reason: "login_required", step: "answer", detail: "x", url: `${TWO_STEP}&again=1` });
    expect(heard).toHaveLength(1);
  });

  it("subscribes when it starts, unsubscribes when it stops, and follows through chooseTab", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync("src/api/live-view.ts", "utf8");
    expect(source).toMatch(/this\.#unfollow = this\.#registry\.onChallengeRepointed\(/);
    const stop = source.slice(source.indexOf("  async stop(reason: string)"));
    expect(stop.slice(0, 600)).toContain("this.#unfollow?.()");
    const follow = source.slice(source.indexOf("  async #follow(url: string)"));
    expect(follow.slice(0, 1200)).toContain("chooseTab(tabs, url,");
    expect(follow.slice(0, 1600)).toContain('type: "followed"');
  });
});

describe("the daemon's idle placeholder", () => {
  const tab = (target_id: string, url: string) => ({ target_id, url, title: "", active: false });
  const IDLE = "http://127.0.0.1:7700/ui/idle?profile=social-instagram";
  const CODE = "https://www.instagram.com/accounts/login/two_factor?next=%2F";
  // The idle page refreshes every ten seconds, so it is always the most recent.
  const idleIsNewest = (id: string) => (id === "idle" ? 100 : 1);

  it("is recognised by its path", () => {
    expect(isIdlePlaceholder(IDLE)).toBe(true);
    expect(isIdlePlaceholder("https://www.instagram.com/")).toBe(false);
  });

  it("never wins over a site tab while a challenge is open, even when it is the newest", () => {
    const tabs = [tab("idle", IDLE), tab("code", CODE)];
    expect(chooseTab(tabs, "https://www.instagram.com/accounts/login/", idleIsNewest)?.target_id).toBe("code");
  });

  it("nor when there is no challenge at all", () => {
    expect(chooseTab([tab("idle", IDLE), tab("code", CODE)], null, idleIsNewest)?.target_id).toBe("code");
  });

  it("is still chosen when it is the only thing open", () => {
    expect(chooseTab([tab("idle", IDLE)], null, idleIsNewest)?.target_id).toBe("idle");
  });
});
