/**
 * The selectors the LinkedIn recipe types into, against the page LinkedIn
 * actually serves.
 *
 * **This is the test that was missing.** The first version of the recipe
 * selected on `input#username`, `[name="session_key"]` and
 * `button[type="submit"]` — what LinkedIn's sign-in used to be — and every unit
 * test passed, because none of them ever put a selector next to a page. The run
 * would have filled two fields and then failed to find anything to press.
 *
 * So the page is served from disk to a real browser and the recipe's own
 * constants are asked whether they find it. jsdom cannot stand in here:
 * `:visible` and `:text-is` are Playwright's, and `:visible` is the half that
 * matters, because the page carries two copies of every field.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pino } from "pino";
import type { Page } from "playwright-core";
import { ChromeSupervisor } from "../src/chrome/supervisor.ts";
import { parseConfig } from "../src/config/load.ts";
import { EMAIL_FIELD, ERROR_BOX, submitControl } from "../src/recipes/linkedin.ts";
import { PASSWORD_FIELD } from "../src/recipes/typing.ts";
import {
  baseConfig,
  yaml,
  removeTestProfileDir,
  refuseIfQuiet,
  TEST_HEADLESS,
} from "./helpers.ts";
import { TEARDOWN_MS } from "./helpers.ts";
import { closeServer } from "../src/api/server.ts";

const PROFILE = "e2elinkedin";
const CDP_PORT = 7922;
const logger = pino({ level: "silent" });

const PAGE = readFileSync("test/fixtures/linkedin/login.html", "utf8");

let server: Server;
let supervisor: ChromeSupervisor;
let page: Page;
let origin: string;

beforeAll(async () => {
  server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(PAGE);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  refuseIfQuiet();
  const doc = baseConfig() as Record<string, unknown>;
  doc["profiles"] = [{ id: PROFILE, class: "anon", cdp_port: CDP_PORT }];
  const profile = parseConfig(yaml(doc)).profiles[0]!;

  supervisor = new ChromeSupervisor({ profile, logger, windowIndex: 11, headless: TEST_HEADLESS });
  await supervisor.start();
  const browser = supervisor.browser!;
  const context = browser.contexts()[0] ?? (await browser.newContext());
  // Nothing but this server: the page names scripts, styles and pictures elsewhere, and none of them is asked for.
  await context.route("**/*", (route) => (route.request().url().startsWith(origin) ? route.continue() : route.abort("blockedbyclient")));
  page = await context.newPage();
  await page.goto(`${origin}/login`, { waitUntil: "domcontentloaded" });
}, 120_000);

afterAll(async () => {
  await page?.close().catch(() => undefined);
  await supervisor?.stop().catch(() => undefined);
  await removeTestProfileDir(supervisor.userDataDir);
  await closeServer(server);
}, TEARDOWN_MS);

describe("the fields the recipe fills", () => {
  /** What makes "exactly one" below worth asking: the page as it was served had a second copy that a person does not see. */
  it("are on the page twice, one copy hidden", async () => {
    for (const field of ['input[type="email"]', 'input[type="password"]']) {
      expect(await page.locator(field).count(), field).toBe(2);
      expect(await page.locator(field).first().isVisible(), field).toBe(false);
    }
  });

  /**
   * One, not two. The page carries a second copy of every field, and a
   * `.first()` that ignored visibility would fill the one nobody can see —
   * which submits an empty form and looks like a rejected password.
   */
  it("finds exactly one visible email field", async () => {
    expect(await page.locator(EMAIL_FIELD).count()).toBe(1);
  });

  it("finds exactly one visible password field", async () => {
    expect(await page.locator(PASSWORD_FIELD).count()).toBe(1);
  });

  it("finds them by what they mean rather than by what they are called", () => {
    // Generated ids and obfuscated classes are why. `autocomplete` is a
    // standard the site has to honour for password managers to work at all,
    // which makes it the thing least likely to move under us.
    expect(EMAIL_FIELD).toContain("autocomplete");
    expect(EMAIL_FIELD).not.toMatch(/#username|session_key/);
  });
}, TEARDOWN_MS);

describe("the control the recipe presses", () => {
  it("finds exactly one, and it is the ordinary sign-in", async () => {
    expect(await submitControl(page).count()).toBe(1);
    expect((await submitControl(page).innerText()).trim()).toBe("Sign in");
    expect(await submitControl(page).isVisible()).toBe(true);
  });

  /**
   * The mistake an inexact match makes, and it is not hypothetical:
   * `button:has-text("Sign in")` matched **two** controls on this page, one of
   * them Apple's. Pressing that hands the owner's session to a flow nothing
   * here can finish.
   */
  it("does not match Sign in with Apple", async () => {
    expect(await page.getByRole("button", { name: "Sign in with Apple", exact: true }).count()).toBe(1);
    expect((await submitControl(page).innerText()).trim()).not.toContain("Apple");
    // The selector that would have got this wrong, kept as the reason.
    expect(await page.locator('button:visible:has-text("Sign in")').count()).toBeGreaterThan(1);
  });

  it("does not depend on a submit type the page does not use", async () => {
    expect(await page.locator('button[type="submit"]').count()).toBe(0);
  });

  /**
   * And `:text-is` does not work here, which is worth pinning because it is the
   * obvious thing to reach for: the button's text lives in a `<span>`, and
   * `:text-is` matches the smallest element containing it.
   */
  it("is not found by exact text on the button, which is why the role is used", async () => {
    expect(await page.locator('button:text-is("Sign in")').count()).toBe(0);
  });
});

/**
 * What the page is, recorded so the next person does not have to rediscover it:
 * there is nothing server-rendered here to post to.
 */
describe("what LinkedIn serves now", () => {
  it("has no form element at all", async () => {
    expect(await page.locator("form").count()).toBe(0);
  });

  it("carries none of the names the old recipe was written against", () => {
    for (const gone of ["session_key", "session_password", "login-submit", "csrf"]) {
      expect(PAGE, gone).not.toContain(gone);
    }
  });
});

/**
 * A healthy sign-in page must not read as a rejected credential.
 *
 * `ERROR_BOX` is broad on purpose — the container only exists once there is an
 * error to put in it, so it could not be matched against a real rejection
 * without submitting a wrong password to the owner's own account. Breadth is
 * the right trade there and it has a cost: `[aria-live]` and `[class*="error"]`
 * are exactly the selectors a redesign turns noisy, and a page that reads as
 * "LinkedIn rejected the credential" would send the owner to fix a password
 * that is fine.
 *
 * So the other half is pinned here: on the page as served, the branch stays
 * silent. This is the test that fails first if the site starts shipping an
 * empty live region, which is the likeliest way this goes wrong.
 */
describe("the rejected-credential branch, on a page with nothing wrong", () => {
  /**
   * The fact, and it is not the one the breadth worry predicted: on the page as
   * served the selector matches **nothing at all**. So the branch is silent for
   * a stronger reason than "what it found was empty" — and the risk today is
   * the opposite of noise. It may never fire, which is why the fall-through
   * names a rejected credential as one of its two possibilities rather than
   * assuming this branch will have caught it.
   */
  it("finds nothing to report on a healthy sign-in page", async () => {
    expect(await page.locator(ERROR_BOX).count()).toBe(0);
  });

  /**
   * And it answers **fast**, which is the defect this test found.
   *
   * `locator(...).first().innerText()` on a selector matching nothing does not
   * return empty: it waits the whole locator timeout and then throws. That cost
   * up to thirty seconds of the run's budget on every attempt reaching this
   * branch, on every page that is not a rejection — and delayed the owner's
   * notification by the same. The recipe counts first now.
   */
  it("does not stall the run waiting for an element that is not there", async () => {
    const started = Date.now();
    const boxes = page.locator(ERROR_BOX);
    const complaint =
      (await boxes.count().catch(() => 0)) === 0
        ? ""
        : await boxes
            .first()
            .innerText({ timeout: 2_000 })
            .catch(() => "");
    expect(complaint.trim()).toBe("");
    // Generously above what a count costs and far below the locator default
    // that was being paid before.
    expect(Date.now() - started).toBeLessThan(3_000);
  }, 20_000);

  /**
   * And if a redesign ever does give the page one of these containers, what is
   * in it must still be empty on a healthy page — the case the breadth worry
   * was actually about. Vacuous today by construction, which is the honest
   * state of it, and it becomes real the moment the site changes.
   */
  it("holds no text in any match, if the page ever grows one", async () => {
    for (const match of await page.locator(ERROR_BOX).all()) {
      expect((await match.innerText({ timeout: 2_000 }).catch(() => "")).trim()).toBe("");
    }
  });
});
