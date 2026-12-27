/**
 * The selector a place's sign-in form is known by, in a real browser: `:visible` inside `:has()` is the browser library's own. Every page is made up and
 * served by the test itself; nothing leaves the machine. Run by name: `npx vitest run test/places-wall.e2e.test.ts`.
 */
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NO_WALL, readWall } from "../src/places/wall.ts";

const ACCOUNT = "https://example.com/account";
const box = (attributes = "") => `<input type="password" name="password" ${attributes}>`;
const SIGN_IN = `<form action="/session" method="post"><input type="hidden" name="token" value="x"><input type="email" name="email">${box()}<button>Sign in</button></form>`;
const CHANGE_PASSWORD = `<h1>Your account</h1><form action="/password">${box()}<input type="password" name="next" autocomplete="new-password"></form>`;
const CHANGE_EMAIL = `<h1>Your account</h1><form action="/settings/email"><input type="email" name="email">${box()}</form>`;

let browser: Browser;
let page: Page;
let html: string;

beforeAll(async () => {
  const executablePath = process.env["ONEBROWSER_TEST_BROWSER"];
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : { channel: "chrome" }) });
  page = await browser.newPage();
  await page.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: `<!doctype html>${html}` }));
}, 60_000);
afterAll(async () => browser?.close());

const show = async (body: string) => {
  html = body;
  await page.goto(ACCOUNT);
};
const found = async (selector: string) => page.locator(selector).first().isVisible();

describe("a sign-in form at the account's own address", () => {
  it("is known again signed out, and not taken for the account page's own password forms", async () => {
    await show(SIGN_IN);
    const wall = await readWall(page, ACCOUNT);
    expect(wall).toEqual({ box: true, form: 'form[action="/session"]:has(input[type="password" i]:visible):has(input[name="email"]:visible):not(:has(input[autocomplete="new-password" i]))' });
    expect(await found(wall.form!)).toBe(true);
    for (const signedIn of [CHANGE_PASSWORD, CHANGE_EMAIL, `<h1>Your account</h1><div hidden>${SIGN_IN}</div>`]) {
      await show(signedIn);
      expect(await found(wall.form!), signedIn).toBe(false);
    }
  });

  it.each([
    ["a user name with no name of its own", `<form><input autocomplete="username">${box()}</form>`, 'input[autocomplete="username" i]'],
    ["an e-mail box with no name", `<form><input type="email">${box()}</form>`, 'input[type="email" i]'],
    ["a box beside nothing, posting somewhere of its own", `<form action="/login">${box()}</form>`, 'form[action="/login"]'],
  ])("is known by %s", async (_what, body, part) => {
    await show(body);
    const { form } = await readWall(page, ACCOUNT);
    expect(form).toContain(part);
    expect(await found(form!)).toBe(true);
  });

  it.each([
    ["a box alone", `<form>${box()}</form>`],
    ["a box posting to the page itself", `<form action="/account">${box()}</form>`],
    ["a box outside any form", box()],
    ["a form for signing up", `<form action="/join"><input name="email">${box('autocomplete="new-password"')}</form>`],
    ["names made anew on every load", `<form action="/s/9f86d081884c7d65"><input name="field-83736251">${box()}</form>`],
  ])("is not made from %s", async (_what, body) => {
    await show(body);
    expect(await readWall(page, ACCOUNT)).toEqual({ box: true, form: null });
  });

  it("sees no box that isn't to be seen", async () => {
    await show(`<div style="display:none">${SIGN_IN}</div>`);
    expect(await readWall(page, ACCOUNT)).toEqual(NO_WALL);
  });
});
