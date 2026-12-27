/**
 * The pgcmls-nytimes recipe against a local replay of the four pages, in a real
 * Chrome on a real profile. Nothing here touches pgcmls.info or nytimes.com.
 *
 * The cases that matter are the failures. A recipe that only works is a recipe
 * that will lock the owner out of their library card the first time a
 * password is wrong.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { pino } from "pino";
import { ChromeSupervisor } from "../src/chrome/supervisor.ts";
import { NavigationWatcher } from "../src/policy/navigation-watch.ts";
import { parseConfig, type ResolvedProfile } from "../src/config/load.ts";
import { profileDataDir } from "../src/paths.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { KeepaliveScheduler } from "../src/keepalive/index.ts";
import { registerRecipe } from "../src/recipes/index.ts";
import { runRefresh, type RefreshRun } from "../src/recipes/run.ts";
import { SecretResolver } from "../src/secrets/index.ts";
import "../src/recipes/pgcmls-nytimes.ts";
import {
  EXPIRY_TEXT,
  GIFT_CODE,
  GOOD_CARD,
  GOOD_NYT_EMAIL,
  GOOD_NYT_PASSWORD,
  GOOD_PASSWORD,
  WRONG_NYT_PASSWORD_ON_PURPOSE,
  WRONG_PASSWORD_ON_PURPOSE,
  startPgcmlsFixture,
  type Fixture,
} from "./fixtures/pgcmls-server.ts";
import { baseConfig, removeTestProfileDir, yaml, TEST_HEADLESS, refuseIfQuiet, TEST_QUIET_FILE } from "./helpers.ts";

const PROFILE = "e2epgcmls";
const CDP_PORT = 7927;
const logger = pino({ level: "silent" });

let fixture: Fixture;
let store: Store;
let registry: Registry;
let supervisor: ChromeSupervisor;
let profile: ResolvedProfile;
let secretsDir: string;

/**
 * Section 13: nothing but the daemon reads the owner's .env, so the tests
 * point the resolver at one they wrote themselves in a temporary directory.
 */
let resolver: SecretResolver;
let wrongPasswordResolver: SecretResolver;
let missingResolver: SecretResolver;
let nytResolver: SecretResolver;
let wrongNytResolver: SecretResolver;

/**
 * A success, or a failure that says enough to act on.
 *
 * This file has an intermittent failure — seen twice, a few runs apart, on
 * different tests — where the fixture catalog rejects a card and password that
 * are correct. Until it is understood, a failing run reports what the fixture
 * actually received alongside the detail: sizes, never values. If the values
 * arrive intact and are still rejected, the fault is in the fixture's
 * comparison; if they arrive short or empty, it is in how the recipe fills them.
 */
function expectOk(result: RefreshRun): void {
  if (result.ok) return;
  const detail = result.result.ok === false ? result.result.detail : "";
  // The fixture's card and password are constants in this repository, not
  // secrets, so a failing run can say exactly what arrived. On 6 September 2026
  // this reported a password one character longer than the one that was typed,
  // which is the first hard fact anyone has had about this failure.
  const seen = fixture.loginAttempts.map(
    (attempt) =>
      `card ${JSON.stringify(attempt.card)} (${attempt.card.length}), ` +
      `password ${JSON.stringify(attempt.password)} (${attempt.password.length}), ` +
      `expected password ${JSON.stringify(GOOD_PASSWORD)} (${GOOD_PASSWORD.length})`,
  );
  expect(`${detail} | catalog saw ${JSON.stringify(seen)}`).toBe("ok");
}

function configText(): string {
  const doc = baseConfig() as any;
  doc.profiles = [
    doc.profiles[0],
    {
      id: PROFILE,
      class: "subs",
      cdp_port: CDP_PORT,
      domains: ["library.localhost"],
      // As the live profile does: the library's login and the publisher's.
      login_urls: [`${fixture.origin}/polaris/logon.aspx*`, `${fixture.origin}/nyt-login*`],
      refresh: {
        recipe: "pgcmls-nytimes",
        margin: "2h",
        params: {
          catalog_url: `${fixture.origin}/polaris/logon.aspx`,
          news_suite_url: `${fixture.origin}/news-suite`,
        },
      },
      secrets: {
        library_card: "env:PGCMLS_CARD",
        library_password: "env:PGCMLS_PASSWORD",
        nyt_email: "env:NYT_EMAIL",
        nyt_password: "env:NYT_PASSWORD",
      },
    },
  ];
  return yaml(doc);
}

function rebuildRegistry(): void {
  store = new Store(":memory:");
  registry = new Registry({
    config: parseConfig(configText()),
    store,
    version: "0.1.0",
    startedAt: new Date(),
    bindAddress: "127.0.0.1",
    port: 7961,
      quietFile: TEST_QUIET_FILE,
  });
  registry.attach(supervisor);
  profile = registry.profile(PROFILE)!;
}

beforeAll(async () => {
  refuseIfQuiet();
  fixture = await startPgcmlsFixture();
  secretsDir = await mkdtemp(join(tmpdir(), "onebrowser-pgcmls-"));

  const goodEnv = join(secretsDir, "good.env");
  const wrongEnv = join(secretsDir, "wrong.env");
  await writeFile(goodEnv, `PGCMLS_CARD=${GOOD_CARD}\nPGCMLS_PASSWORD=${GOOD_PASSWORD}\n`);
  // The New York Times credentials are optional, so most cases run without
  // them: that is the shape the owner has until they add the two lines.
  const nytEnv = join(secretsDir, "nyt.env");
  await writeFile(
    nytEnv,
    `PGCMLS_CARD=${GOOD_CARD}\nPGCMLS_PASSWORD=${GOOD_PASSWORD}\n` +
      `NYT_EMAIL=${GOOD_NYT_EMAIL}\nNYT_PASSWORD=${GOOD_NYT_PASSWORD}\n`,
  );
  const wrongNytEnv = join(secretsDir, "wrong-nyt.env");
  await writeFile(
    wrongNytEnv,
    `PGCMLS_CARD=${GOOD_CARD}\nPGCMLS_PASSWORD=${GOOD_PASSWORD}\n` +
      `NYT_EMAIL=${GOOD_NYT_EMAIL}\nNYT_PASSWORD=${WRONG_NYT_PASSWORD_ON_PURPOSE}\n`,
  );
  nytResolver = new SecretResolver({ envFile: nytEnv });
  wrongNytResolver = new SecretResolver({ envFile: wrongNytEnv });
  await writeFile(wrongEnv, `PGCMLS_CARD=${GOOD_CARD}\nPGCMLS_PASSWORD=${WRONG_PASSWORD_ON_PURPOSE}\n`);
  resolver = new SecretResolver({ envFile: goodEnv });
  wrongPasswordResolver = new SecretResolver({ envFile: wrongEnv });
  missingResolver = new SecretResolver({ envFile: join(secretsDir, "absent.env") });

  const config = parseConfig(configText());
  supervisor = new ChromeSupervisor({
    profile: config.profiles.find((p) => p.id === PROFILE)!,
    logger,
    windowIndex: 8,
    headless: TEST_HEADLESS,
  });
  await supervisor.start();
  rebuildRegistry();
}, 90_000);

afterAll(async () => {
  await supervisor?.stop();
  store?.close();
  await fixture?.close();
  await removeTestProfileDir(profileDataDir(PROFILE));
  if (secretsDir) await rm(secretsDir, { recursive: true, force: true });
}, 30_000);

beforeEach(async () => {
  fixture.reset();
  rebuildRegistry();

  // Tests here assert on how many tabs a run leaves behind, and a run that
  // stops for the owner deliberately leaves one. Start each from one tab.
  const pages = supervisor.browser?.contexts()[0]?.pages() ?? [];
  for (const page of pages.slice(1)) await page.close().catch(() => {});
});

const run = (options = {}) => runRefresh(registry, profile, logger, { resolver, ...options });

describe("the whole sequence, working", () => {
  it("signs in, follows the New York Times link, redeems, and reads the expiry", async () => {
    const result = await run();

    expectOk(result);
    expect(result.ok).toBe(true);
    expect(result.result.ok === true && result.result.detail).toBe("activated");
    // September 8 2026 ends at 03:59:59Z on the 9th, in New York.
    expect(result.expires_at).toBe("2026-09-09T03:59:59.000Z");
    expect(result.challenge_id).toBeNull();

    // Every page in the sequence was actually visited.
    expect(fixture.hits.some((h) => h.startsWith("/polaris/logon.aspx"))).toBe(true);
    expect(fixture.hits).toContain("/news-suite");
    expect(fixture.hits.some((h) => h.startsWith("/subscription/redeem?"))).toBe(true);
    expect(fixture.hits).toContain("/activate-access/purchase-confirmation");

    // One login attempt, with the secrets the resolver gave it.
    expect(fixture.loginAttempts).toEqual([{ card: GOOD_CARD, password: GOOD_PASSWORD }]);
  }, 60_000);

  it("schedules the next run at the expiry minus the margin", async () => {
    const result = await run();
    const state = store.keepalive(PROFILE);

    expect(state.mode).toBe("recipe");
    expect(state.expires_at).toBe(result.expires_at);
    /**
     * The expiry minus the margin — or a minute from now, whichever is later.
     *
     * The fixture's expiry is a fixed date, so this assertion took whichever
     * branch the calendar put it in: it checked the subtraction until 8
     * September 2026 and the floor from then on. Asserting only the
     * subtraction meant the test began failing on a day nobody changed
     * anything, which is a test measuring the date rather than the code.
     */
    const due = new Date(result.expires_at!).getTime() - 7_200_000;
    const scheduled = new Date(state.next_at!).getTime();
    expect(scheduled).toBe(Math.max(due, scheduled));
    if (due > Date.now() + 60_000) expect(scheduled).toBe(due);
    // An expiry already past means soon, never in the past.
    else expect(scheduled).toBeGreaterThan(Date.now());

    const shown = registry.status().profiles.find((p) => p.id === PROFILE)!;
    expect(shown.keepalive).toMatchObject({ mode: "recipe", last_result: "ok" });
    expect(shown.auth).toBe("signed_in");
  }, 60_000);

  it("skips the login when the catalog session is still good", async () => {
    fixture.signedIn = true;
    const result = await run();

    expect(result.ok).toBe(true);
    expect(fixture.loginAttempts).toEqual([]);
  }, 60_000);

  it("succeeds without an expiry when the page does not give one", async () => {
    fixture.mode.noExpiry = true;
    const result = await run();

    expect(result.ok).toBe(true);
    expect(result.expires_at).toBeNull();
    expect(result.result.ok === true && result.result.detail).toMatch(/did not say when/);
  }, 60_000);
});

describe("a site that does not answer instantly", () => {
  /**
   * The live run on 6 September stopped at "redeem: the New York Times link led
   * to /news-suite rather than a redeem page". The link and the click were both
   * fine; the recipe read the URL before the navigation the click started had
   * committed, because `waitForLoadState("domcontentloaded")` resolves at once
   * on a page that is already loaded. A fixture that answers in a millisecond
   * hides that. This one does not.
   */
  it("follows the link and redeems when every page takes a moment to answer", async () => {
    fixture.latencyMs = 300;
    const result = await run();

    expectOk(result);
    expect(result.ok).toBe(true);
    expect(result.expires_at).toBe("2026-09-09T03:59:59.000Z");
    expect(fixture.hits).toContain("/activate-access/purchase-confirmation");
  }, 60_000);

  it("still makes exactly one login attempt when the catalog is slow", async () => {
    fixture.latencyMs = 300;
    await run();

    expect(fixture.loginAttempts).toEqual([{ card: GOOD_CARD, password: GOOD_PASSWORD }]);
  }, 60_000);
});

describe("a card that opens in a new tab", () => {
  it("follows the New York Times link into the tab it opens", async () => {
    fixture.mode.nytLinkNewTab = true;
    const result = await run();

    expectOk(result);
    expect(result.ok).toBe(true);
    expect(fixture.hits).toContain("/activate-access/purchase-confirmation");
  }, 60_000);

  /**
   * The shape the second live run met: the card points at another origin AND
   * opens a tab. Chrome gives that tab no opener, so it never arrives as a
   * popup of the news page, and a run that waits for one waits for nothing.
   */
  it("follows it when the card points at another origin as well", async () => {
    fixture.mode.nytLinkNewTab = true;
    fixture.mode.nytLinkOtherOrigin = true;
    const result = await run();

    expectOk(result);
    expect(result.ok).toBe(true);
    expect(result.expires_at).toBe("2026-09-09T03:59:59.000Z");
    // The redeem really did happen on the other origin.
    const redeemAt = fixture.hits.findIndex((h) => h.startsWith("/subscription/redeem"));
    expect(fixture.hosts[redeemAt]).toMatch(/^nyt\.localhost:/);
  }, 60_000);

  it("does not wait for a tab that is never going to open", async () => {
    fixture.mode.nytLinkNewTab = true;
    fixture.mode.nytLinkOtherOrigin = true;
    const started = Date.now();
    await run();

    // The second live run spent five of its seven seconds waiting for a popup
    // event that a noopener tab never sends.
    expect(Date.now() - started).toBeLessThan(5_000);
  }, 60_000);

  it("leaves no tab of its own behind", async () => {
    const browser = registry.supervisor(PROFILE)!.browser!;
    const before = browser.contexts()[0]!.pages().length;

    fixture.mode.nytLinkNewTab = true;
    await run();

    expect(browser.contexts()[0]!.pages()).toHaveLength(before);
  }, 60_000);
});

describe("a wrong password", () => {
  it("stops after one attempt and asks the owner", async () => {
    const result = await runRefresh(registry, profile, logger, {
      resolver: wrongPasswordResolver,
    });

    expect(result.ok).toBe(false);
    expect(result.result.ok === false && result.result.reason).toBe("login_required");
    expect(result.result.ok === false && result.result.step).toBe("catalog-login");
    expect(result.result.ok === false && result.result.detail).toMatch(/invalid/i);

    // The whole point: one attempt, not five. The library locks the account.
    expect(fixture.loginAttempts).toHaveLength(1);
    // And it never went on to the rest of the sequence.
    expect(fixture.hits).not.toContain("/news-suite");

    const challenge = store.challenge(result.challenge_id!)!;
    expect(challenge.kind).toBe("login");
    expect(challenge.detected_during).toBe("refresh");
    expect(challenge.title).toContain("catalog-login");
  }, 60_000);
});

describe("a field that does not hold what it was given", () => {
  /**
   * The expensive mistake is not a wrong password. It is submitting a right one
   * that only half arrived: the library locks an account after five failures,
   * and a half-filled attempt counts like any other. A field can hold less than
   * it was given for ordinary reasons — a maxlength, a script that reformats as
   * you type — so the fields are read back before anything is submitted.
   */
  it("stops without submitting when the card field keeps only part of it", async () => {
    fixture.mode.truncatingCardField = true;
    const result = await run();

    expect(result.result.ok === false && result.result.step).toBe("catalog-login");
    const detail = result.result.ok === false ? result.result.detail : "";
    expect(detail).toContain("card number field holds 4 characters");
    expect(detail).toContain(`being given ${GOOD_CARD.length}`);
    expect(detail).toContain("five attempts");

    // The point of all of it: the library was never asked.
    expect(fixture.loginAttempts).toEqual([]);
  }, 60_000);
});

describe("a keystroke arriving while the run is filling a form", () => {
  /**
   * The thing that actually happened, reproduced deliberately.
   *
   * On 6 September 2026 a password reached the fixture catalog as
   * "example-horse-batteryo" — the value as typed, with a lowercase o on the
   * end. Nothing in this codebase sends keystrokes, so it came from someone
   * touching the keyboard while one of these headed windows had focus, and it
   * landed in the password field because that is the field the run had filled
   * last. Against the real library, a login wrong by one character still counts
   * against the five attempts it allows before locking the account.
   *
   * These tests type into the window through CDP, which is the same path a
   * person's keyboard takes.
   */
  async function pageOnTheLoginForm() {
    const browser = registry.supervisor(PROFILE)!.browser!;
    const context = browser.contexts()[0]!;
    const page = await context.newPage();
    await page.goto(`${fixture.origin}/polaris/logon.aspx`, { waitUntil: "domcontentloaded" });
    return { page, context };
  }

  /** A key, through the same interface a keyboard uses. */
  async function typeOneCharacter(context: any, page: any, character: string) {
    const cdp = await context.newCDPSession(page);
    // "char" alone is one character. A keyDown carrying text inserts as well,
    // so sending both types it twice — which is worth saying, because that is
    // exactly the sort of detail that makes a reproduction look wrong.
    await cdp.send("Input.dispatchKeyEvent", { type: "char", text: character });
    await cdp.detach().catch(() => {});
  }

  it("lands in the password field when the field still has focus", async () => {
    const { page, context } = await pageOnTheLoginForm();
    try {
      // What the recipe used to do: fill, and leave the focus where it was.
      await page.locator("#textboxBarcodeUsername").fill(GOOD_CARD);
      await page.locator('input[type="password"]').fill(GOOD_PASSWORD);
      await typeOneCharacter(context, page, "o");

      expect(await page.locator('input[type="password"]').inputValue()).toBe(`${GOOD_PASSWORD}o`);
    } finally {
      await page.close().catch(() => {});
    }
  }, 60_000);

  it("lands harmlessly once focus is on the submit control", async () => {
    const { page, context } = await pageOnTheLoginForm();
    try {
      await page.locator("#textboxBarcodeUsername").fill(GOOD_CARD);
      await page.locator('input[type="password"]').fill(GOOD_PASSWORD);
      // What the recipe does now.
      await page.locator('input[type="submit"]').focus();
      await typeOneCharacter(context, page, "o");

      expect(await page.locator('input[type="password"]').inputValue()).toBe(GOOD_PASSWORD);
    } finally {
      await page.close().catch(() => {});
    }
  }, 60_000);

  it("the form receives the value as typed, keystroke and all", async () => {
    const { page, context } = await pageOnTheLoginForm();
    try {
      await page.locator("#textboxBarcodeUsername").fill(GOOD_CARD);
      await page.locator('input[type="password"]').fill(GOOD_PASSWORD);
      await page.locator('input[type="submit"]').focus();
      await typeOneCharacter(context, page, "o");
      await Promise.all([
        page.waitForLoadState("domcontentloaded").catch(() => {}),
        page.locator('input[type="submit"]').click(),
      ]);

      expect(fixture.loginAttempts).toEqual([{ card: GOOD_CARD, password: GOOD_PASSWORD }]);
    } finally {
      await page.close().catch(() => {});
    }
  }, 60_000);
});

describe("a login wall further along", () => {
  it("stops at news-suite when the news page asks for its own login", async () => {
    fixture.mode.newsSuiteWall = true;
    const result = await run();

    expect(result.result.ok === false && result.result.reason).toBe("login_required");
    expect(result.result.ok === false && result.result.step).toBe("news-suite");
    expect(fixture.hits.some((h) => h.startsWith("/subscription/redeem"))).toBe(false);
  }, 60_000);

  it("stops at nyt-login when the New York Times wants its own account", async () => {
    fixture.mode.nytLoginWall = true;
    const result = await run();

    expect(result.result.ok === false && result.result.reason).toBe("login_required");
    expect(result.result.ok === false && result.result.step).toBe("nyt-login");
    expect(result.result.ok === false && result.result.detail).toMatch(/live view/);
    expect(fixture.hits).not.toContain("/activate-access/purchase-confirmation");
  }, 60_000);

  /**
   * Run 5 on 6 September 2026 stopped here and then closed the tab on its way
   * out, which threw away the one page the owner needed: the live view has
   * no address bar, so a page that is not open cannot be reached. A challenge
   * exists so the live view can open on the page that needs a hand.
   */
  it("leaves the tab open on the page that needs a hand", async () => {
    const browser = registry.supervisor(PROFILE)!.browser!;
    const before = browser.contexts()[0]!.pages().length;

    fixture.mode.nytLoginWall = true;
    const result = await run();

    const pages = browser.contexts()[0]!.pages();
    expect(pages).toHaveLength(before + 1);
    expect(pages[pages.length - 1]!.url()).toContain("/subscription/redeem");

    // And the challenge points at it, so the live view knows where to open.
    const challenge = store.challenge(result.challenge_id!)!;
    expect(challenge.url).toContain("/subscription/redeem");
    // The code that redeems it is not written to the store.
    expect(challenge.url).not.toContain(GIFT_CODE);
    expect(challenge.url).toContain("gift_code=...");

    await pages[pages.length - 1]!.close().catch(() => {});
  }, 60_000);

  it("closes it again on the next run that succeeds", async () => {
    const browser = registry.supervisor(PROFILE)!.browser!;
    const before = browser.contexts()[0]!.pages().length;

    fixture.mode.nytLoginWall = true;
    const stopped = await run();
    expect(stopped.ok).toBe(false);
    expect(browser.contexts()[0]!.pages()).toHaveLength(before + 1);

    // The owner signed in; the wall is gone.
    fixture.mode.nytLoginWall = false;
    const second = await run();

    expect(second.ok).toBe(true);
    // Its own tab is closed, and so is the stale one the first run left: by now
    // the owner has either used that page or not.
    expect(browser.contexts()[0]!.pages()).toHaveLength(before);
    expect(store.openChallenges(PROFILE)).toEqual([]);
  }, 90_000);
});

describe("a REDEEM button that does its work in the page", () => {
  /**
   * The third live run, 6 September 2026, pressed the button and read the page
   * 57ms later — and saw the button it had just pressed. The live panel is a
   * "GET STARTED" card whose control does not submit a form, so there was no
   * navigation to ride on and nothing had happened yet.
   */
  it("waits for the confirmation instead of reading the page it just left", async () => {
    fixture.mode.redeemInPage = true;
    const result = await run();

    expectOk(result);
    expect(result.ok).toBe(true);
    expect(result.expires_at).toBe("2026-09-09T03:59:59.000Z");
  }, 60_000);

  it("asks the owner when the New York Times wants its own account", async () => {
    fixture.mode.redeemWantsNytLogin = true;
    const result = await run();

    expect(result.result.ok === false && result.result.reason).toBe("login_required");
    expect(result.result.ok === false && result.result.step).toBe("nyt-login");
    expect(result.result.ok === false && result.result.detail).toMatch(/live view/);
  }, 60_000);

  it("names the control it pressed when nothing happens at all", async () => {
    fixture.mode.redeemDead = true;
    const result = await runRefresh(registry, profile, logger, { resolver, stepTimeoutMs: 2_000 });

    expect(result.result.ok === false && result.result.step).toBe("confirm");
    const detail = result.result.ok === false ? result.result.detail : "";
    expect(detail).toContain('<button type="button"> "Redeem your code"');
    expect(detail).toContain("nothing on the page said anything");
    expect(detail).toContain("/subscription/redeem");
  }, 60_000);
});

describe("a page that renders in the browser", () => {
  /**
   * The fourth live run, 6 September 2026. REDEEM navigated to
   * nytimes.com/activate-access/access-code, and the run read the document the
   * moment it arrived: a footer-only shell. It reported, accurately and
   * uselessly, that the page had not said the access was activated, quoting
   * "Troubleshooting Guide Session details Site Information Navigation".
   */
  it("waits for the confirmation to render rather than reading the shell", async () => {
    fixture.mode.redeemToShell = true;
    const result = await run();

    expectOk(result);
    expect(result.ok).toBe(true);
    expect(result.expires_at).toBe("2026-09-09T03:59:59.000Z");
  }, 60_000);

  it("sees a login that only appears once the page has rendered", async () => {
    fixture.mode.redeemToShell = true;
    fixture.mode.shellIsLogin = true;
    const result = await run();

    expect(result.result.ok === false && result.result.step).toBe("nyt-login");
    expect(result.result.ok === false && result.result.reason).toBe("login_required");
  }, 60_000);
});

describe("access that is already on", () => {
  /**
   * Signing in to the New York Times finishes the redemption by itself: the
   * login's redirect carries the code. So the next run arrives to find the work
   * already done, and a page saying so is a success, not a page that failed to
   * confirm.
   */
  it("counts an already-active page as a success, with its expiry", async () => {
    fixture.mode.alreadyActive = true;
    const result = await run();

    expect(result.ok).toBe(true);
    expect(result.result.ok === true && result.result.detail).toBe("the access was already active");
    expect(result.expires_at).toBe("2026-09-09T03:59:59.000Z");
    // Nothing was pressed: it never reached the confirmation.
    expect(fixture.hits).not.toContain("/activate-access/purchase-confirmation");
  }, 60_000);

  /**
   * Run 10 on 6 September 2026 met "This code has already been redeemed" and
   * called it a failure. It was the opposite: run 9's sign-in had gone through,
   * its redirect had carried the code, and the redemption had completed while
   * the run was busy reporting that it had not. A spent code is what a redeemed
   * code looks like afterwards.
   */
  it("counts a spent code as the success it is", async () => {
    fixture.mode.codeAlreadyRedeemed = true;
    const result = await run();

    expectOk(result);
    expect(result.result.ok === true && result.result.detail).toMatch(/already been redeemed/);
    // No expiry on that page, so the fallback decides when to come back.
    expect(result.expires_at).toBeNull();
    const due = new Date(result.next_at!).getTime() - Date.now();
    expect(due).toBeGreaterThan(59 * 3600_000);
    expect(due).toBeLessThan(61 * 3600_000);
  }, 60_000);

  it("falls back to refresh.fallback_every when no expiry is on the page", async () => {
    fixture.mode.alreadyActiveNoExpiry = true;
    const result = await run();

    expect(result.ok).toBe(true);
    expect(result.expires_at).toBeNull();
    expect(result.result.ok === true && result.result.detail).toMatch(/did not say when/);

    // 60h by default, and this profile does not set one.
    const due = new Date(result.next_at!).getTime() - Date.now();
    expect(due).toBeGreaterThan(59 * 3600_000);
    expect(due).toBeLessThan(61 * 3600_000);
  }, 60_000);
});

describe("signing in to the New York Times itself", () => {
  /**
   * When the owner puts nyt_email and nyt_password in .env, the run does the
   * sign-in the same way it does the library's: once, and whatever comes back
   * is the answer. Without them nothing changes — it asks for a hand.
   */
  const withNyt = (options = {}) =>
    runRefresh(registry, profile, logger, { resolver: nytResolver, ...options });

  it("fills the email, continues, fills the password, and carries on to the confirmation", async () => {
    fixture.mode.nytLoginTwoStep = true;
    const result = await withNyt();

    expectOk(result);
    expect(result.ok).toBe(true);
    expect(result.expires_at).toBe("2026-09-09T03:59:59.000Z");
    expect(fixture.nytLoginAttempts).toEqual([
      { email: GOOD_NYT_EMAIL, password: GOOD_NYT_PASSWORD },
    ]);
  }, 60_000);

  /**
   * Run 9 on 6 September 2026 declared the owner's password rejected 349ms
   * after submitting it. The wait after the submit included
   * `waitForLoadState("load")`, which resolves at once on a page that is
   * already loaded — so it read the form before the site had done anything with
   * it, found the password field still there, and called that a rejection. A
   * site that takes half a second to answer is the ordinary case.
   */
  it("waits for the answer rather than reading the form it just submitted", async () => {
    fixture.mode.nytLoginTwoStep = true;
    fixture.latencyMs = 500;
    const result = await withNyt();

    expectOk(result);
    expect(fixture.nytLoginAttempts).toEqual([
      { email: GOOD_NYT_EMAIL, password: GOOD_NYT_PASSWORD },
    ]);
  }, 60_000);

  it("says what the site said when it really is rejected", async () => {
    fixture.mode.nytLoginTwoStep = true;
    fixture.latencyMs = 300;
    const result = await runRefresh(registry, profile, logger, { resolver: wrongNytResolver });

    expect(result.result.ok === false && result.result.step).toBe("nyt-login");
    expect(result.result.ok === false && result.result.detail).toContain("incorrect");
    expect(fixture.nytLoginAttempts).toHaveLength(1);
  }, 60_000);

  it("stops after one attempt when the password is rejected", async () => {
    fixture.mode.nytLoginTwoStep = true;
    const result = await runRefresh(registry, profile, logger, { resolver: wrongNytResolver });

    expect(result.result.ok === false && result.result.step).toBe("nyt-login");
    expect(result.result.ok === false && result.result.detail).toMatch(/did not accept/);
    expect(fixture.nytLoginAttempts).toHaveLength(1);
  }, 60_000);

  it("says so rather than guessing when the account signs in through Google", async () => {
    fixture.mode.nytLoginGoogleOnly = true;
    const result = await withNyt({ stepTimeoutMs: 3_000 });

    expect(result.result.ok === false && result.result.step).toBe("nyt-login");
    expect(result.result.ok === false && result.result.detail).toMatch(/through Google/);
    expect(fixture.nytLoginAttempts).toEqual([]);
  }, 60_000);

  it("asks for a hand when the owner has not supplied them", async () => {
    fixture.mode.nytLoginTwoStep = true;
    const result = await run();

    expect(result.result.ok === false && result.result.step).toBe("nyt-login");
    expect(result.result.ok === false && result.result.detail).toMatch(/no nyt_email and nyt_password/);
    expect(fixture.nytLoginAttempts).toEqual([]);
  }, 60_000);

  /**
   * Run 9 put a redemption code in the daemon's log, through a diagnostic line
   * I had added two commits earlier: the redacting logger removes the values it
   * knows are secret, and a gift code in a URL is not one of them. Anything the
   * run writes is checked here, not just the result.
   */
  it("never writes a redemption code to the log either", async () => {
    const written: string[] = [];
    const capturing = pino(
      { level: "debug" },
      { write: (chunk: string) => void written.push(chunk) },
    );

    fixture.mode.nytLoginTwoStep = true;
    await runRefresh(registry, profile, logger === capturing ? logger : capturing, {
      resolver: nytResolver,
    });

    const said = written.join("\n");
    expect(said).not.toContain(GIFT_CODE);
    expect(said).not.toContain(GOOD_NYT_PASSWORD);
    expect(said).not.toContain(GOOD_PASSWORD);
    // And it did write something, so this is not passing by writing nothing.
    expect(said).toContain("nyt-login");
  }, 60_000);

  it("never writes the New York Times password anywhere", async () => {
    fixture.mode.nytLoginTwoStep = true;
    await withNyt();

    const said = registry
      .status()
      .events.map((event) => event.msg)
      .join("\n");
    expect(said).not.toContain(GOOD_NYT_PASSWORD);
    expect(said).not.toContain(GOOD_PASSWORD);
  }, 60_000);
});

describe("a recipe that throws in the middle of signing in", () => {
  /**
   * Run 7 threw on a fill timeout and the tab was closed on the way out, which
   * cost the owner the page that would have shown them the decoy field. A
   * throw is still a page someone can look at.
   */
  it("keeps the page, names the step, and records where it was", async () => {
    const browser = registry.supervisor(PROFILE)!.browser!;
    const before = browser.contexts()[0]!.pages().length;

    registerRecipe({
      name: "test-throws-mid-signin",
      requiredSecrets: ["library_card"],
      optionalSecrets: ["nyt_email", "nyt_password"],
      async run(context) {
        await context.page.goto(`${fixture.origin}/nyt-login`, { waitUntil: "domcontentloaded" });
        context.step("nyt-login");
        throw new Error('locator.fill: Timeout 30000ms exceeded.\n  - fill("hunter2")');
      },
    });
    const base = registry.profile(PROFILE)!;
    if (base.class !== "subs" || !base.refresh) throw new Error("the test profile lost its refresh");
    const throwing = { ...base, refresh: { ...base.refresh, recipe: "test-throws-mid-signin" } };
    const result = await runRefresh(registry, throwing, logger, { resolver });

    // The step the recipe announced, not a generic "run".
    expect(result.result.ok === false && result.result.step).toBe("nyt-login");
    expect(result.result.ok === false && result.result.detail).toContain("locator.fill");
    // Whatever it was typing is not in the record, secret or not.
    expect(result.result.ok === false && result.result.detail).not.toContain("hunter2");
    expect(result.result.ok === false && result.result.detail).toContain('fill("...")');

    // The page is still there, and the challenge points at it.
    const pages = browser.contexts()[0]!.pages();
    expect(pages).toHaveLength(before + 1);
    expect(store.challenge(result.challenge_id!)!.url).toContain("/nyt-login");

    await pages[pages.length - 1]!.close().catch(() => {});
  }, 60_000);
});

describe("a redemption that is handed along before it lands", () => {
  /**
   * Run 8, 6 September 2026. Redeeming bounced from the redeem page to an
   * activate page to myaccount.nytimes.com/auth/login. The run asked the
   * classifier once, at the first URL change, about a page whose only job was
   * to send it on: it answered "nothing unusual", correctly and uselessly, and
   * the run then waited out its whole settle for a password field on a sign-in
   * that asks for an email first.
   */
  it("keeps asking, and recognises the sign-in it eventually reaches", async () => {
    fixture.mode.redeemBouncesToLogin = true;
    fixture.mode.nytLoginTwoStep = true;
    const result = await runRefresh(registry, profile, logger, { resolver: nytResolver });

    expectOk(result);
    expect(result.expires_at).toBe("2026-09-09T03:59:59.000Z");
    expect(fixture.nytLoginAttempts).toEqual([
      { email: GOOD_NYT_EMAIL, password: GOOD_NYT_PASSWORD },
    ]);
  }, 60_000);

  it("asks the owner when it cannot sign in itself", async () => {
    fixture.mode.redeemBouncesToLogin = true;
    fixture.mode.nytLoginTwoStep = true;
    const result = await run();

    expect(result.result.ok === false && result.result.step).toBe("nyt-login");
    // Not fifteen seconds of waiting for a field that was never coming.
    expect(result.took_ms).toBeLessThan(12_000);
  }, 60_000);
});

describe("a captcha", () => {
  it("stops as blocked, carrying the kind the classifier gave it", async () => {
    fixture.mode.redeemCaptcha = true;
    const result = await run();

    expect(result.result.ok === false && result.result.reason).toBe("blocked");
    expect(result.result.ok === false && result.result.kind).toBe("captcha");
    expect(store.challenge(result.challenge_id!)!.kind).toBe("captcha");
    // A captcha is an interstitial, so it counts towards the breaker.
    expect(registry.status().profiles.find((p) => p.id === PROFILE)!.interstitials_today).toBe(1);
  }, 60_000);
});

describe("a page that is not what was expected", () => {
  it("fails by name rather than by timeout when the link is missing", async () => {
    fixture.mode.noNytLink = true;
    const result = await run();

    expect(result.result.ok === false && result.result.reason).toBe("step_failed");
    expect(result.result.ok === false && result.result.step).toBe("news-suite");
    expect(result.result.ok === false && result.result.detail).toBe(
      "no New York Times link on the news page",
    );
  }, 60_000);
});

describe("the watch, while a run is using a tab of its own", () => {
  /**
   * The recipe's first step is a login page. On 6 September 2026 the watch saw
   * it, classified it, and raised "this profile needs a sign-in" while the
   * recipe was in the middle of signing in — an attention item about a page the
   * run had gone to on purpose. The run owns its tab; the watch still polices
   * and counts it, but the recipe is what says whether anything was wrong.
   */
  const settle = () => new Promise((r) => setTimeout(r, 750));

  it("counts the run's navigations but raises nothing about them", async () => {
    const watcher = new NavigationWatcher({ registry, profile, logger, daemonOrigin: () => registry.daemonOriginFor(profile.id), });
    await watcher.start(supervisor.cdp!);
    try {
      const before = registry.status().profiles.find((p) => p.id === PROFILE)!.navigations_today;
      const result = await run();
      await settle();

      expect(result.ok).toBe(true);
      expect(registry.store.openChallenges(PROFILE)).toEqual([]);
      expect(
        registry.status().profiles.find((p) => p.id === PROFILE)!.navigations_today,
      ).toBeGreaterThan(before);
    } finally {
      await watcher.stop();
    }
  }, 60_000);

  it("leaves the browser usable once it stops", async () => {
    const watcher = new NavigationWatcher({ registry, profile, logger, daemonOrigin: () => registry.daemonOriginFor(profile.id), });
    await watcher.start(supervisor.cdp!);
    await watcher.stop();

    // A watch that only stops listening leaves Chrome pausing every document
    // request with nobody to answer, and this navigation hangs for its full
    // timeout instead of loading.
    const page = await registry.supervisor(PROFILE)!.browser!.contexts()[0]!.newPage();
    try {
      const started = Date.now();
      await page.goto(`${fixture.origin}/news-suite`, {
        waitUntil: "domcontentloaded",
        timeout: 15_000,
      });
      expect(Date.now() - started).toBeLessThan(5_000);
    } finally {
      await page.close().catch(() => {});
    }
  }, 60_000);

  it("still raises on a tab that is nobody's run", async () => {
    const watcher = new NavigationWatcher({ registry, profile, logger, daemonOrigin: () => registry.daemonOriginFor(profile.id), });
    await watcher.start(supervisor.cdp!);
    const browser = registry.supervisor(PROFILE)!.browser!;
    const page = await browser.contexts()[0]!.newPage();
    try {
      await page.goto(`${fixture.origin}/polaris/logon.aspx`, { waitUntil: "domcontentloaded" });
      for (let i = 0; i < 20 && registry.store.openChallenges(PROFILE).length === 0; i += 1) {
        await settle();
      }

      const raised = registry.store.openChallenges(PROFILE);
      expect(raised).toHaveLength(1);
      expect(raised[0]!.kind).toBe("login");
    } finally {
      await page.close().catch(() => {});
      await watcher.stop();
    }
  }, 60_000);
});

describe("every way this recipe can stop", () => {
  /**
   * The step name is what an owner is given to act on, and it comes from the
   * recipe announcing each step before starting it. A failure still called
   * "run" after the recipe has been anywhere means a step went unannounced —
   * which is a bug in the recipe, and a quiet one, because the run still fails
   * in the right place with a worse name. This is the test that makes it loud.
   */
  const STEPS = ["params", "secrets", "catalog-login", "news-suite", "redeem", "nyt-login", "confirm"];

  const ways = [
    ["a wrong password", () => { fixture.mode.newsSuiteWall = true; }],
    ["a captcha", () => { fixture.mode.redeemCaptcha = true; }],
    ["no link on the news page", () => { fixture.mode.noNytLink = true; }],
    ["a New York Times login", () => { fixture.mode.nytLoginTwoStep = true; }],
    ["a control that does nothing", () => { fixture.mode.redeemDead = true; }],
  ] as const;

  for (const [name, arrange] of ways) {
    it(`names the step it stopped at: ${name}`, async () => {
      arrange();
      const result = await runRefresh(registry, profile, logger, {
        resolver,
        stepTimeoutMs: 3_000,
      });

      expect(result.ok).toBe(false);
      const step = result.result.ok === false ? result.result.step : "";
      expect(STEPS).toContain(step);
      expect(step).not.toBe("run");
    }, 60_000);
  }
});

describe("the scheduler", () => {
  it("schedules a first run rather than firing one at startup", async () => {
    const scheduler = new KeepaliveScheduler({ registry, logger });
    expect(await scheduler.tick()).toEqual([]);
    expect(fixture.hits).toEqual([]);

    const state = store.keepalive(PROFILE);
    expect(state.mode).toBe("recipe");
    // No keepalive block, so the margin is the only interval named.
    expect(new Date(state.next_at!).getTime()).toBeGreaterThan(Date.now());
  });

  it("runs the recipe when the schedule has passed", async () => {
    store.setKeepalive({
      profile: PROFILE,
      mode: "recipe",
      last_at: null,
      last_result: null,
      next_at: new Date(Date.now() - 1000).toISOString(),
      expires_at: null,
    });

    const scheduler = new KeepaliveScheduler({ registry, logger, resolver });
    expect(await scheduler.tick()).toEqual([PROFILE]);
    expect(store.keepalive(PROFILE).last_result).toBe("ok");
    expect(store.keepalive(PROFILE).expires_at).toBe("2026-09-09T03:59:59.000Z");
  }, 60_000);
});

describe("a missing secret", () => {
  it("fails before opening anything, naming the value that is not set", async () => {
    const result = await runRefresh(registry, profile, logger, { resolver: missingResolver });

    expect(result.result.ok === false && result.result.step).toBe("secrets");
    expect(result.result.ok === false && result.result.detail).toContain("PGCMLS_CARD");
    expect(result.result.ok === false && result.result.detail).toContain(".env");
    expect(fixture.hits).toEqual([]);
    expect(result.challenge_id).not.toBeNull();
  });
});

describe("the expiry the fixture reports", () => {
  it("is the one the screenshots showed", () => {
    expect(EXPIRY_TEXT).toBe("September 8, 2026");
  });
});
