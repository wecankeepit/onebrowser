/**
 * The Business Journal's and the Jewish Times' sign-in (password-form.ts),
 * against local replays of their shapes in a real Chrome: a WooCommerce
 * account page (login form beside a register form, both boxes at once), the
 * Jewish Times' account page whose login is a hidden modal and WordPress's own
 * wp-login.php beside it, and an email-first form. Nothing here touches bizjournals.com or jewishtimes.com;
 * the challenge widget's host is answered here, and everything else off this
 * server is aborted.
 *
 * Pinned: one attempt with the two secrets and nothing else; the register form
 * never typed into; the password typed only when a password box comes; a
 * challenge frame, a code, a rejected password or an unrecognised page handed
 * to the owner, described with the email masked; a session confirmed by a
 * sign-out link on the site's own page, whose path the success names, or
 * where the answer landed, where a challenge frame beside it is not a hand-over;
 * a "remember me" box ticked, by its name or its label, and no other box.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { pino } from "pino";
import type { Page } from "playwright-core";
import { ChromeSupervisor } from "../src/chrome/supervisor.ts";
import { parseConfig } from "../src/config/load.ts";
import { closeServer } from "../src/api/server.ts";
import { BIZJOURNALS, JEWISHTIMES, passwordFormSignIn, type PasswordFormSignIn } from "../src/recipes/password-form.ts";
import { recipeFor, type RecipeContext, type RefreshResult } from "../src/recipes/index.ts";
import { baseConfig, yaml, removeTestProfileDir, refuseIfQuiet, TEST_HEADLESS, TEARDOWN_MS } from "./helpers.ts";

const PROFILE = "e2epwform";
const CDP_PORT = 7926;
const EMAIL = "fixture-reader@example.test";
const PASSWORD = "fixture-xxxx-not-real";
const logger = pino({ level: "silent" });

type Mode = "ok" | "wrong" | "code" | "turnstile" | "two-logins" | "named" | "nothing" | "recaptcha" | "home-bare" | "cached" | "class-only";
let mode: Mode = "ok";
let posts: { form: string; fields: Record<string, string> }[] = [];
let server: Server;
let origin: string;
let supervisor: ChromeSupervisor;
let page: Page;

const html = (body: string) => `<!doctype html><html><head><title>Fixture</title></head><body>${body}</body></html>`;
const signedOutHome = html(`<header><a href="/login">Sign In</a></header><main>News</main>`);
const signedInHome = (logout: string) => html(`<header><a href="${logout}">Sign Out</a></header><main>News</main>`);

/** The Jewish Times' shape: WooCommerce's account page, login and register side by side. */
const WP_ACCOUNT = () =>
  html(`<div class="u-columns">
    <h2>Login</h2>
    <form method="post" action="/wp/login" class="woocommerce-form-login">
      <input type="text" name="username" id="username" autocomplete="username">
      <input type="password" name="password" id="password" autocomplete="current-password">
      <label><input type="checkbox" name="rememberme"> Remember me</label>
      <button type="submit" name="login" value="Log in">Log in</button>
      <a href="/myaccount/lost-password/">Lost your password?</a>
    </form>
    ${mode === "two-logins" ? `<form method="post" action="/wp/login2"><input type="email" name="email"><button type="submit">Sign in</button></form>` : ""}
    <h2>Register</h2>
    <form method="post" action="/wp/register" class="woocommerce-form-register">
      <input type="email" name="email" id="reg_email" autocomplete="email">
      <button type="submit" name="register" value="Register">Register</button>
    </form>
    ${mode === "turnstile" ? `<iframe src="https://challenges.cloudflare.com/cdn-cgi/challenge-platform/turnstile"></iframe>` : ""}
  </div>`);

/** The Jewish Times' account page signed out: tagDiv's login modal, hidden until the header's "Sign in" is pressed (the manager's anonymous fetch, 29 October). */
const JT_ACCOUNT = html(`<header><a href="#login-form" class="td-login-modal-js">Sign in</a></header>
  <div id="login-form" style="display:none"><form id="loginForm" action="#" method="post">
    <input class="td-login-input" type="text" name="login_email" autocomplete="username">
    <input class="td-login-input" type="password" name="login_pass">
    <input type="button" name="login_button" value="Log In">
  </form></div><main>My Account</main>`);
/** WordPress's own login page, visible on load. */
const WP_LOGIN = (error = "") =>
  html(`<div id="login">${error}<form name="loginform" id="loginform" action="/jt/wp-login.php" method="post">
    <label for="user_login">Username or Email Address</label><input type="text" name="log" id="user_login" autocomplete="username">
    <label for="user_pass">Password</label><input type="password" name="pwd" id="user_pass" autocomplete="current-password">
    <label><input name="rememberme" type="checkbox" id="rememberme" value="forever"> Remember Me</label>
    <input type="submit" name="wp-submit" id="wp-submit" value="Log In">
    <input type="hidden" name="redirect_to" value="/jt/wp-admin/profile.php">
  </form><p id="nav"><a href="/jt/wp-login.php?action=lostpassword">Lost your password?</a></p></div>`);
/** An invisible reCAPTCHA's frame, as a signed-in page may carry on every page. */
const RECAPTCHA = `<iframe src="https://www.google.com/recaptcha/api2/anchor?size=invisible"></iframe>`;

/** The Business Journal's shape, as far as this test can know it: the email first, then a password page. */
const EMAIL_FIRST = () =>
  html(
    mode === "named"
      ? `<form method="post" action="/bbj/email"><input name="first_name"><input type="email" name="email"><button type="submit">Continue</button></form>`
      : mode === "nothing"
        ? `<h1>Welcome back</h1><p>We could not find ${EMAIL}.</p>`
        : `<form method="post" action="/bbj/email"><input type="email" name="email" autocomplete="email"><button type="submit">Continue</button><a href="/sso/google">Continue with Google</a></form>`,
  );
const BBJ_PASSWORD = html(
  `<form method="post" action="/bbj/password"><input type="password" name="password"><label><input type="checkbox" name="newsletter"> Send me the newsletter</label><label><input type="checkbox" name="persist"> Keep me signed in</label><button type="submit">Sign In</button></form>`,
);

beforeAll(async () => {
  server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://x");
    const cookie = request.headers.cookie ?? "";
    const read = () =>
      new Promise<Record<string, string>>((ok) => {
        let body = "";
        request.on("data", (c) => (body += c));
        request.on("end", () => ok(Object.fromEntries(new URLSearchParams(body))));
      });
    const send = (body: string) => response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(body);
    const signIn = (where: string, logoutCookie: string) => response.writeHead(302, { location: where, "set-cookie": `${logoutCookie}; Path=/` }).end();

    if (url.pathname === "/wp/myaccount/") {
      if (/wp_session=1/.test(cookie)) return send(html(`<nav><a href="/wp/myaccount/customer-logout/?_wpnonce=abc">Log out</a></nav><p>Hello, Reader.</p>`));
      return send(WP_ACCOUNT());
    }
    if (url.pathname.startsWith("/wp/")) {
      return void read().then((fields) => {
        posts.push({ form: url.pathname, fields });
        if (url.pathname === "/wp/login" && mode !== "wrong" && fields.username === EMAIL && fields.password === PASSWORD) return signIn("/wp/myaccount/", "wp_session=1");
        return send(WP_ACCOUNT().replace("<h2>Login</h2>", "<p>Error: the password you entered is incorrect.</p><h2>Login</h2>"));
      });
    }
    if (url.pathname === "/jt/myaccount/") {
      if (!/jt_session=1/.test(cookie)) return send(JT_ACCOUNT);
      // Measured signed in, 29 October: no sign-out link anywhere, WordPress's body class instead.
      if (mode === "class-only") return send(html(`<main>My Account</main>`).replace("<body>", '<body class="logged-in">'));
      return send(html(mode === "home-bare" || mode === "cached" ? `<main>My Account</main>` : `<nav><a href="/jt/myaccount/customer-logout/?_wpnonce=abc">Log out</a></nav><main>My Account</main>`));
    }
    if (url.pathname === "/jt/wp-login.php") {
      if (request.method !== "POST") return send(WP_LOGIN());
      return void read().then((fields) => {
        posts.push({ form: url.pathname, fields });
        if (mode !== "wrong" && fields.log === EMAIL && fields.pwd === PASSWORD) return signIn(fields.redirect_to ?? "/jt/wp-admin/", "jt_session=1");
        return send(WP_LOGIN(`<div id="login_error">Error: the password you entered is incorrect.</div>`));
      });
    }
    if (url.pathname === "/jt/wp-admin/profile.php") return send(html(`${mode === "cached" || mode === "class-only" ? "" : `<a href="/jt/wp-login.php?action=logout&amp;_wpnonce=def">Log Out</a>`}<h1>Profile</h1>`));
    if (url.pathname === "/bbj/baltimore/") {
      if (!/bbj_session=1/.test(cookie)) return send(signedOutHome);
      return send(signedInHome("/login/baltimore/logout").replace("</body>", `${mode === "recaptcha" ? RECAPTCHA : ""}</body>`));
    }
    if (url.pathname === "/bbj/login") return send(EMAIL_FIRST());
    if (url.pathname === "/bbj/email") {
      return void read().then((fields) => {
        posts.push({ form: url.pathname, fields });
        if (mode === "code") return send(html(`<p>Enter the code we sent.</p><input name="code" inputmode="numeric" autocomplete="one-time-code">`));
        return send(BBJ_PASSWORD);
      });
    }
    if (url.pathname === "/bbj/password") {
      return void read().then((fields) => {
        posts[posts.length - 1]!.fields = { ...posts[posts.length - 1]!.fields, ...fields };
        if (mode === "wrong" || fields.password !== PASSWORD) return send(BBJ_PASSWORD.replace("<form", "<p>That password is not right.</p><form"));
        return signIn("/bbj/baltimore/", "bbj_session=1");
      });
    }
    response.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  refuseIfQuiet();
  const doc = baseConfig() as Record<string, unknown>;
  doc["profiles"] = [{ id: PROFILE, class: "anon", cdp_port: CDP_PORT }];
  supervisor = new ChromeSupervisor({ profile: parseConfig(yaml(doc)).profiles[0]!, logger, windowIndex: 23, headless: TEST_HEADLESS });
  await supervisor.start();
  const browser = supervisor.browser!;
  const context = browser.contexts()[0] ?? (await browser.newContext());
  await context.route("**/*", (route) => {
    const url = route.request().url();
    if (url.startsWith(origin)) return route.continue();
    // The widget's host, answered here: its frame is what the recipe reads, never its contents.
    if (["challenges.cloudflare.com", "www.google.com"].includes(new URL(url).hostname)) return route.fulfill({ status: 200, contentType: "text/html", body: "<p>widget</p>" });
    return route.abort("blockedbyclient");
  });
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
  posts = [];
  await page.context().clearCookies();
});

const WP: () => PasswordFormSignIn = () => ({ ...JEWISHTIMES, home: `${origin}/wp/myaccount/`, signIn: `${origin}/wp/myaccount/` });
const JT: () => PasswordFormSignIn = () => ({ ...JEWISHTIMES, home: `${origin}/jt/myaccount/`, signIn: `${origin}/jt/wp-login.php` });
const BBJ: () => PasswordFormSignIn = () => ({ ...BIZJOURNALS, home: `${origin}/bbj/baltimore/`, signIn: `${origin}/bbj/login` });

async function run(spec: PasswordFormSignIn): Promise<{ result: RefreshResult; steps: string[] }> {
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
  return { result: await passwordFormSignIn(spec).run(context), steps };
}

it("registers both recipes on the profile's two secrets", () => {
  for (const name of ["bizjournals", "jewishtimes"]) expect(recipeFor(name)?.requiredSecrets).toEqual(["account_email", "account_password"]);
});

describe("the Jewish Times: a hidden login modal on the account page, and wp-login.php", () => {
  it("signs in on wp-login.php, the form the account page hides, and confirms on /myaccount/", async () => {
    expect(new URL(JEWISHTIMES.signIn).pathname).toBe("/wp-login.php");
    const { result, steps } = await run(JT());
    expect(result).toMatchObject({ ok: true, detail: "signed in; landed on /jt/wp-admin/profile.php, and /jt/myaccount/ shows a sign-out link to /jt/myaccount/customer-logout/; Remember me was ticked" });
    expect(posts).toEqual([{ form: "/jt/wp-login.php", fields: { log: EMAIL, pwd: PASSWORD, rememberme: "forever", "wp-submit": "Log In", redirect_to: "/jt/wp-admin/profile.php" } }]);
    expect(steps).toEqual(["check", "form", "answer"]);
  }, 60_000);

  it("is signed in by the sign-out link where it landed when the account page shows none, and says so", async () => {
    mode = "home-bare";
    const { result } = await run(JT());
    expect(result).toMatchObject({
      ok: true,
      detail: "signed in; landed on /jt/wp-admin/profile.php with a sign-out link to /jt/wp-login.php?action=logout, though /jt/myaccount/ shows none, so the keep-alive's marker is not on that page; Remember me was ticked",
    });
    expect(posts).toHaveLength(1);
  }, 60_000);

  it("names the page it landed on when neither it nor the account page shows a sign-out link", async () => {
    mode = "cached";
    const { result } = await run(JT());
    expect(result).toMatchObject({
      ok: false,
      reason: "login_required",
      step: "answer",
      detail: expect.stringMatching(/^the sign-in was submitted and landed on \/jt\/wp-admin\/profile\.php with no sign-out link or body\.logged-in, and http:\/\/127\.0\.0\.1:\d+\/jt\/myaccount\/ shows none either\. The page shows: /),
    });
    expect(posts).toHaveLength(1);
  }, 60_000);

  it("is signed in by body.logged-in where its pages carry no sign-out link, and says that was the marker", async () => {
    mode = "class-only";
    const { result } = await run(JT());
    expect(result).toMatchObject({ ok: true, detail: "signed in; landed on /jt/wp-admin/profile.php, and /jt/myaccount/ shows body.logged-in; Remember me was ticked" });
    expect(posts).toHaveLength(1);
    posts = [];
    const again = await run(JT());
    expect(again.result).toMatchObject({ ok: true, detail: "already signed in (body.logged-in); the session was not lapsed after all" });
    expect(posts).toEqual([]);
    // Only an entry that names a selector reads one; the sign-out link is everyone else's proof.
    expect(BIZJOURNALS.signedInSelector).toBeUndefined();
  }, 60_000);

  it("hands a rejected password over once", async () => {
    mode = "wrong";
    const { result } = await run(JT());
    expect(result).toMatchObject({ ok: false, reason: "login_required", step: "answer", detail: expect.stringMatching(/still there after submitting, on \/jt\/wp-login\.php: the password in \.env may have been rejected\. The page shows: .*password you entered is incorrect/) });
    expect(posts).toHaveLength(1);
  }, 60_000);
});

describe("a WooCommerce account page", () => {
  it("types both boxes of the login form once, never the register form, and confirms by the sign-out link", async () => {
    const { result, steps } = await run(WP());
    expect(result).toMatchObject({ ok: true, detail: expect.stringContaining("a sign-out link to /wp/myaccount/customer-logout/") });
    expect(posts).toEqual([{ form: "/wp/login", fields: { username: EMAIL, password: PASSWORD, rememberme: "on", login: "Log in" } }]);
    expect(steps).toEqual(["check", "form", "answer"]);
  }, 60_000);

  it("does nothing when the page already shows a sign-out link", async () => {
    await page.context().addCookies([{ name: "wp_session", value: "1", url: origin }]);
    const { result } = await run(WP());
    expect(result).toMatchObject({ ok: true, detail: expect.stringMatching(/^already signed in/) });
    expect(posts).toEqual([]);
  }, 60_000);

  it("hands a rejected password to the owner, once, and says what the page shows without the email", async () => {
    mode = "wrong";
    const { result } = await run(WP());
    expect(result).toMatchObject({ ok: false, reason: "login_required", step: "answer", detail: expect.stringMatching(/may have been rejected\. The page shows: .*password you entered is incorrect/) });
    expect(posts).toHaveLength(1);
  }, 60_000);

  it("types nothing with a challenge widget on the page, or two forms that could each be the login", async () => {
    mode = "turnstile";
    const walled = await run(WP());
    expect(walled.result).toMatchObject({ ok: false, reason: "login_required", step: "form", detail: expect.stringMatching(/put a challenge \(challenges\.cloudflare\.com\)/) });
    mode = "two-logins";
    const two = await run(WP());
    expect(two.result).toMatchObject({ ok: false, step: "form", detail: expect.stringMatching(/2 forms could each be the login form/) });
    expect(posts).toEqual([]);
  }, 60_000);
});

describe("an email-first form (the Business Journal)", () => {
  it("submits the email, types the password once a password box comes, and confirms by /login/<market>/logout", async () => {
    const { result, steps } = await run(BBJ());
    expect(result).toMatchObject({ ok: true, detail: expect.stringMatching(/a sign-out link to \/login\/baltimore\/logout; Remember me was ticked$/) });
    // "Keep me signed in" by its label; the newsletter box is left alone.
    expect(posts).toEqual([{ form: "/bbj/email", fields: { email: EMAIL, password: PASSWORD, persist: "on" } }]);
    expect(steps).toEqual(["check", "form", "password", "answer"]);
  }, 60_000);

  it("is not handed over for a challenge frame beside the sign-out link it landed on", async () => {
    mode = "recaptcha";
    const { result } = await run(BBJ());
    expect(result).toMatchObject({ ok: true, detail: expect.stringContaining("a sign-out link to /login/baltimore/logout") });
    expect(posts).toHaveLength(1);
  }, 60_000);

  it("hands a code step over without typing the password, and a rejected one after typing it once", async () => {
    mode = "code";
    const code = await run(BBJ());
    expect(code.result).toMatchObject({ ok: false, reason: "login_required", step: "password", detail: expect.stringMatching(/asked for a code/) });
    expect(posts).toEqual([{ form: "/bbj/email", fields: { email: EMAIL } }]);
    mode = "wrong";
    posts = [];
    const wrong = await run(BBJ());
    expect(wrong.result).toMatchObject({ ok: false, step: "answer", detail: expect.stringMatching(/may have been rejected/) });
    expect(posts).toHaveLength(1);
  }, 60_000);

  it("types nothing into a form that asks for a name, or on a page with no form, which it describes masked", async () => {
    mode = "named";
    const named = await run(BBJ());
    expect(named.result).toMatchObject({ ok: false, step: "form", detail: expect.stringMatching(/no form is a login form \(a form asking for a name\)/) });
    mode = "nothing";
    const nothing = await run(BBJ());
    expect(nothing.result).toMatchObject({ ok: false, step: "form", detail: expect.stringMatching(/offered no email box\. The page shows: headings "Welcome back"/) });
    expect((nothing.result as { detail: string }).detail).toContain("We could not find <secret>.");
    expect((nothing.result as { detail: string }).detail).not.toContain(EMAIL);
    expect(posts).toEqual([]);
  }, 60_000);
});
