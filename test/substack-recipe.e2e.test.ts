/**
 * Substack's sign-in, M32 (8), against a local replay of its pages in a real
 * Chrome, drawn from what the live sign-in page and the signed-out inbox showed
 * on 9 October 2026. Nothing here touches substack.com.
 *
 * Pinned: one attempt with the two secrets and nothing else, through the
 * "Sign in with password" path; nothing typed on a page that is not the
 * sign-in form by its heading and its boxes, nor with an empty password; a
 * code, an emailed link, a challenge, a rejected password or a page that never
 * moves on handed to the owner with where it stopped; a session confirmed
 * on the inbox, not assumed.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { pino } from "pino";
import type { Page } from "playwright-core";
import { ChromeSupervisor } from "../src/chrome/supervisor.ts";
import { parseConfig } from "../src/config/load.ts";
import { closeServer } from "../src/api/server.ts";
import { SUBSTACK, substackSignIn } from "../src/recipes/substack.ts";
import type { RecipeContext, RefreshResult } from "../src/recipes/index.ts";
import { baseConfig, yaml, removeTestProfileDir, refuseIfQuiet, TEST_HEADLESS, TEARDOWN_MS } from "./helpers.ts";

const PROFILE = "e2esubstack";
const CDP_PORT = 7934;
const EMAIL = "fixture-reader@example.test";
const PASSWORD = "fixture-xxxx-not-real";
const logger = pino({ level: "silent" });

type Mode =
  | "ok"
  | "wrong"
  | "code"
  | "emailed"
  | "stuck"
  | "still-signed-out"
  | "captcha"
  | "magic-only"
  | "no-password-path"
  | "create-form"
  | "name-box";
let mode: Mode = "ok";
let attempts: { email: string; password: string }[] = [];
let server: Server;
let origin: string;
let supervisor: ChromeSupervisor;
let page: Page;

const html = (title: string, body: string) => `<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`;
/** A sample feed, as the inbox draws behind its dialog signed out and as itself signed in. */
const FEED = `<main><a href="https://www.example-letter.test/p/a-post"><span>EXAMPLE LETTER</span><div>A post's title</div><div>Its subtitle.</div></a></main>`;
/** The sign-in page as measured: the email box, the password path, Continue; the password box revealed by the path. */
function signInPage(options: { revealed?: boolean; said?: string } = {}): string {
  const heading = mode === "create-form" ? "Create your account" : "Sign in to Substack";
  const nameBox = mode === "create-form" || mode === "name-box" ? `<input type="text" name="name" placeholder="Name">` : "";
  const path =
    mode === "no-password-path"
      ? ""
      : `<a href="javascript:void(0)" id="by-password"${options.revealed ? " hidden" : ""} onclick="${
          mode === "magic-only"
            ? "document.getElementById('note').textContent = 'Check your email for a magic link to sign in.'"
            : "document.getElementById('pw').hidden = false; this.hidden = true"
        }">Sign in with password</a>`;
  return html(
    "Sign in to Substack",
    `<h1>${heading}</h1>${options.said ?? ""}<p id="note"></p>
    <form method="post" action="/sign-in/submit">
      <button type="button">Back</button>
      ${nameBox}<input type="email" name="email" autocomplete="email" placeholder="Email">
      <div id="pw"${options.revealed ? "" : " hidden"}>
        <input type="password" name="password" autocomplete="current-password" placeholder="Password">
        <button type="button">Show password</button>
        <a href="/account/forgot">Set a new password</a> ∙ <a href="javascript:void(0)">Sign in with email</a>
      </div>
      ${path}
      <button type="submit">Continue</button>
    </form>
    <p>First time here? <a href="/explore">Create an account</a></p><h2>Stay signed in</h2>`,
  );
}

beforeAll(async () => {
  server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://x");
    const signedIn = /ss=1/.test(request.headers.cookie ?? "");
    const read = () =>
      new Promise<URLSearchParams>((ok) => {
        let body = "";
        request.on("data", (c) => (body += c));
        request.on("end", () => ok(new URLSearchParams(body)));
      });
    const send = (body: string) => response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(body);
    if (url.pathname === "/inbox") {
      // Signed out: the sample feed behind a dialog headed "Sign in to Substack", drawn a moment after the page.
      const dialog = `<script>setTimeout(() => document.body.insertAdjacentHTML("beforeend", '<div role="dialog"><h2>Sign in to Substack</h2><input type="email" placeholder="Your email"><a href="#">Sign in with password</a></div>'), 400);</script>`;
      return send(html("Subscriptions | Substack", `${FEED}${signedIn ? "" : dialog}`));
    }
    if (url.pathname === "/sign-in") return send(signInPage());
    if (url.pathname === "/sign-in/submit") {
      return void read().then((form) => {
        attempts.push({ email: form.get("email") ?? "", password: form.get("password") ?? "" });
        if (mode === "wrong" || form.get("password") !== PASSWORD) return send(signInPage({ revealed: true, said: "<p>Invalid email or password</p>" }));
        if (mode === "code") return send(html("Verify", `<p>Enter the code we sent.</p><input name="code" inputmode="numeric" autocomplete="one-time-code">`));
        if (mode === "emailed") return send(html("Check", `<p>Check your email: we sent you a sign-in link.</p>`));
        if (mode === "stuck") return send(html("Sign in to Substack", `<p>One moment…</p>`));
        if (mode === "captcha") return send(html("Sign in to Substack", `<p>Verifying you are human.</p>`));
        response.writeHead(302, { location: "/home", ...(mode === "still-signed-out" ? {} : { "set-cookie": "ss=1; Path=/" }) }).end();
      });
    }
    if (url.pathname === "/home") return send(html("Substack", FEED));
    response.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  refuseIfQuiet();
  const doc = baseConfig() as Record<string, unknown>;
  doc["profiles"] = [{ id: PROFILE, class: "anon", cdp_port: CDP_PORT }];
  supervisor = new ChromeSupervisor({ profile: parseConfig(yaml(doc)).profiles[0]!, logger, windowIndex: 18, headless: TEST_HEADLESS });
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

async function run(secrets: Record<string, string> = { account_email: EMAIL, account_password: PASSWORD }): Promise<{ result: RefreshResult; steps: string[] }> {
  const steps: string[] = [];
  const context = {
    page,
    params: {},
    secrets,
    classify: (snapshot: { html: string }) => (/Verifying you are human/.test(snapshot.html) ? { kind: "captcha", reason: "fixture" } : null),
    logger,
    step: (name: string) => steps.push(name),
    focusStolen: () => {},
    stepTimeoutMs: 4_000,
  } as unknown as RecipeContext;
  const recipe = substackSignIn({ ...SUBSTACK, inbox: `${origin}/inbox`, signIn: `${origin}/sign-in` });
  return { result: await recipe.run(context), steps };
}

describe("Substack's sign-in, by password", () => {
  it("reveals the password box, types the email and the password once, presses Continue once, and confirms on the inbox", async () => {
    const { result, steps } = await run();
    expect(result).toMatchObject({ ok: true, detail: expect.stringMatching(/^signed in; landed on 127\.0\.0\.1:\d+\/home, and the inbox shows no sign-in dialog$/) });
    expect(attempts).toEqual([{ email: EMAIL, password: PASSWORD }]);
    expect(steps).toEqual(["check", "sign-in", "answer"]);
  }, 60_000);

  it("does nothing when the inbox shows no sign-in dialog", async () => {
    await page.context().addCookies([{ name: "ss", value: "1", url: origin }]);
    const { result } = await run();
    expect(result).toMatchObject({ ok: true, detail: expect.stringMatching(/already signed in/) });
    expect(attempts).toEqual([]);
  }, 60_000);

  it("types nothing while the password secret is empty, and says which line of .env to fill", async () => {
    const { result } = await run({ account_email: EMAIL, account_password: "" });
    expect(result).toMatchObject({ ok: false, reason: "step_failed", step: "check", detail: expect.stringMatching(/account_password secret is empty \(SUBSTACK_PASSWORD in \.env\); nothing was typed/) });
    expect(attempts).toEqual([]);
  }, 60_000);

  it("hands a rejected password to the owner, and does not try again", async () => {
    mode = "wrong";
    const { result } = await run();
    expect(result).toMatchObject({ ok: false, reason: "login_required", step: "answer", detail: expect.stringMatching(/did not accept that email and password \("Invalid"\); not trying again/) });
    expect(attempts).toHaveLength(1);
  }, 60_000);

  it.each([
    ["code", /asking for a code/],
    ["emailed", /sent a sign-in link instead/],
    ["stuck", /still there after submitting/],
    ["captcha", /put a captcha in front of the sign-in/],
    ["still-signed-out", /the inbox still shows "Sign in to Substack"/],
  ] as const)("hands %s after the one attempt to the owner", async (m, detail) => {
    mode = m;
    const { result } = await run();
    expect(result).toMatchObject({ ok: false, reason: "login_required", step: "answer", detail: expect.stringMatching(detail) });
    expect(attempts).toHaveLength(1);
  }, 60_000);
});

describe("typing only on the sign-in form", () => {
  it.each([
    ["magic-only", /offers only an emailed sign-in link here \("Check your email"\)/],
    ["no-password-path", /no single way to sign in with a password: found 0 controls reading exactly "Sign in with password"/],
    ["create-form", /is not the sign-in form \(it is not headed "Sign in to Substack"\)/],
    ["name-box", /is not the sign-in form \(its boxes are text, email, not one email box\)/],
  ] as const)("stops on %s, having typed nothing", async (m, detail) => {
    mode = m;
    const { result } = await run();
    expect(result).toMatchObject({ ok: false, reason: "login_required", step: "sign-in", detail: expect.stringMatching(detail) });
    expect((result as { detail: string }).detail).toMatch(/nothing was typed/);
    expect(attempts).toEqual([]);
    // And the boxes are empty: nothing was typed into the page either.
    expect(await page.locator('input[type="email"][name="email"]').first().inputValue()).toBe("");
  }, 60_000);
});
