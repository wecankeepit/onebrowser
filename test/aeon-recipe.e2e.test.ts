/**
 * Aeon's sign-in, M32, against a local replay of its two steps in a real
 * Chrome. Nothing here touches aeon.co or aeonmedia.co.
 *
 * Pinned: one attempt with the two secrets and nothing else; the password
 * typed only when a password box comes after Continue; a code, an emailed link,
 * a rejected password or a page with no single control handed to the owner
 * with where it stopped; a session confirmed on the home page, not assumed.
 */
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { pino } from "pino";
import type { Page } from "playwright-core";
import { ChromeSupervisor } from "../src/chrome/supervisor.ts";
import { parseConfig } from "../src/config/load.ts";
import { closeServer } from "../src/api/server.ts";
import { AEON, aeonSignIn } from "../src/recipes/aeon.ts";
import type { RecipeContext, RefreshResult } from "../src/recipes/index.ts";
import { baseConfig, yaml, removeTestProfileDir, refuseIfQuiet, TEST_HEADLESS, TEARDOWN_MS } from "./helpers.ts";

const PROFILE = "e2eaeon";
const CDP_PORT = 7900;
const EMAIL = "fixture-reader@example.test";
const PASSWORD = "fixture-xxxx-not-real";
const logger = pino({ level: "silent" });

type Mode = "ok" | "wrong" | "code" | "emailed" | "two-continues" | "google-continue";
let mode: Mode = "ok";
let attempts: { email?: string; password?: string }[] = [];
let server: Server;
let origin: string;
let supervisor: ChromeSupervisor;
let page: Page;

const html = (body: string) => `<!doctype html><html><head><title>Aeon</title></head><body>${body}</body></html>`;
const PASSWORD_PAGE = html(`<form method="post" action="/sign-in/password"><input type="password" name="password"><button type="submit">Sign in</button></form><p>Or email me a sign-in link instead.</p>`);

beforeAll(async () => {
  server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://x");
    const signedIn = /aeon_session=1/.test(request.headers.cookie ?? "");
    const read = () => new Promise<URLSearchParams>((ok) => {
      let body = "";
      request.on("data", (c) => (body += c));
      request.on("end", () => ok(new URLSearchParams(body)));
    });
    const send = (body: string, headers: Record<string, string> = {}) =>
      response.writeHead(200, { "content-type": "text/html; charset=utf-8", ...headers }).end(body);
    if (url.pathname === "/") {
      return send(html(signedIn ? `<header><a href="/account">Account</a></header><main>Essays</main>` : `<header><button>SIGN IN</button></header><main>Essays</main>`));
    }
    if (url.pathname === "/sign-in" && request.method === "GET") {
      const controls =
        mode === "two-continues"
          ? `<button type="submit">Continue</button><button type="button">Continue</button>`
          : mode === "google-continue"
            ? // One control named exactly Continue, whose words are another way in.
              `<button type="submit" aria-label="Continue">Continue with Google</button>`
            : `<button type="submit">Continue</button>`;
      return send(html(`<form method="post" action="/sign-in/email"><input type="email" name="email" autocomplete="email">${controls}</form>`));
    }
    if (url.pathname === "/sign-in/email") {
      return void read().then((form) => {
        attempts.push({ email: form.get("email") ?? "" });
        if (mode === "code") return send(html(`<p>Enter the code we sent.</p><input name="code" inputmode="numeric" autocomplete="one-time-code">`));
        if (mode === "emailed") return send(html(`<p>Check your email: we’ve sent you a sign-in link.</p>`));
        return send(PASSWORD_PAGE);
      });
    }
    if (url.pathname === "/sign-in/password") {
      return void read().then((form) => {
        attempts[attempts.length - 1]!.password = form.get("password") ?? "";
        if (mode === "wrong" || form.get("password") !== PASSWORD) return send(PASSWORD_PAGE.replace("<form", "<p>Wrong password.</p><form"));
        response.writeHead(302, { location: "/welcome", "set-cookie": "aeon_session=1; Path=/" }).end();
      });
    }
    if (url.pathname === "/welcome") return send(html(`<p>Welcome back.</p>`));
    if (url.pathname === "/fixture") return send(readFileSync("test/fixtures/front-page-login/aeon-sign-in.html", "utf8"));
    response.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  refuseIfQuiet();
  const doc = baseConfig() as Record<string, unknown>;
  doc["profiles"] = [{ id: PROFILE, class: "anon", cdp_port: CDP_PORT }];
  supervisor = new ChromeSupervisor({ profile: parseConfig(yaml(doc)).profiles[0]!, logger, windowIndex: 16, headless: TEST_HEADLESS });
  await supervisor.start();
  const browser = supervisor.browser!;
  const context = browser.contexts()[0] ?? (await browser.newContext());
  await context.route("**/*", (route) => (route.request().url().startsWith(origin) ? route.continue() : route.abort("blockedbyclient")));
  page = await context.newPage();
}, 120_000);

afterAll(async () => {
  await page?.close().catch(() => undefined);
  await supervisor?.stop().catch(() => undefined);
  await removeTestProfileDir(supervisor.userDataDir);
  await closeServer(server);
}, TEARDOWN_MS);

beforeEach(async () => {
  mode = "ok";
  attempts = [];
  await page.context().clearCookies();
});

async function run(): Promise<{ result: RefreshResult; steps: string[] }> {
  const steps: string[] = [];
  const context = {
    page,
    params: {},
    secrets: { account_email: EMAIL, account_password: PASSWORD },
    classify: () => null,
    logger,
    step: (name: string) => steps.push(name),
    focusStolen: () => {},
    stepTimeoutMs: 4_000,
  } as unknown as RecipeContext;
  const recipe = aeonSignIn({ ...AEON, home: `${origin}/`, signIn: `${origin}/sign-in?site=aeon` });
  return { result: await recipe.run(context), steps };
}

describe("Aeon's sign-in, two steps", () => {
  it("types the email, then the password once a password box comes, presses each control once, and confirms on home", async () => {
    const { result, steps } = await run();
    expect(result).toMatchObject({ ok: true });
    expect(attempts).toEqual([{ email: EMAIL, password: PASSWORD }]);
    expect(steps).toEqual(["check", "email", "password", "answer"]);
  }, 60_000);

  it("does nothing when home no longer says SIGN IN", async () => {
    await page.context().addCookies([{ name: "aeon_session", value: "1", url: origin }]);
    const { result } = await run();
    expect(result).toMatchObject({ ok: true, detail: expect.stringMatching(/already signed in/) });
    expect(attempts).toEqual([]);
  }, 60_000);

  it("hands a rejected password to the owner, and does not try again", async () => {
    mode = "wrong";
    const { result } = await run();
    expect(result).toMatchObject({ ok: false, reason: "login_required", step: "answer", detail: expect.stringMatching(/still there after submitting/) });
    expect(attempts).toHaveLength(1);
  }, 60_000);

  it.each([
    ["code", /asked for a code or sent a sign-in link/],
    ["emailed", /asked for a code or sent a sign-in link/],
  ] as const)("hands a %s step to the owner without typing the password", async (m, detail) => {
    mode = m;
    const { result } = await run();
    expect(result).toMatchObject({ ok: false, reason: "login_required", step: "password", detail: expect.stringMatching(detail) });
    expect(attempts).toEqual([{ email: EMAIL }]);
  }, 60_000);

  it("presses nothing when Continue is not exactly one control, or is another way in", async () => {
    mode = "two-continues";
    const two = await run();
    expect(two.result).toMatchObject({ ok: false, reason: "login_required", step: "email", detail: expect.stringMatching(/found 2 controls named exactly "Continue"/) });
    mode = "google-continue";
    const google = await run();
    expect(google.result).toMatchObject({ ok: false, reason: "login_required", step: "email", detail: expect.stringMatching(/mentions Google, and that one is never pressed/) });
    expect(attempts).toEqual([]);
  }, 60_000);
});

/** The selectors are the real page's: each names exactly one thing on Aeon's own sign-in page, as captured. */
it("finds exactly one email box and one Continue on Aeon's captured sign-in page", async () => {
  await page.goto(`${origin}/fixture`, { waitUntil: "domcontentloaded" });
  expect(await page.locator(AEON.email).count()).toBe(1);
  expect(await page.getByRole("button", { name: AEON.continueLabel, exact: true }).count()).toBe(1);
  expect(await page.locator(AEON.password).count()).toBe(0);
}, 60_000);
