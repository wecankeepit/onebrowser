/**
 * The bcpl-wsj recipe against a local replay of the whole sequence, in a real
 * Chrome. Nothing here touches bcpl.info, the catalog or wsj.com.
 *
 * Pinned: one attempt at each sign-in with the secrets given (the barcode with
 * its spaces taken out); REGISTER pressed only with `register: press`, and then
 * with marketing off and terms on; the first live run's `stop` reports the
 * boxes and presses nothing; anything unexpected stops by name.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { pino } from "pino";
import type { Page } from "playwright-core";
import { ChromeSupervisor } from "../src/chrome/supervisor.ts";
import { parseConfig } from "../src/config/load.ts";
import { closeServer } from "../src/api/server.ts";
import type { RenewalHold } from "../src/recipes/renewal-hold.ts";
import { bcplWsj, CHECK_EVERY_MS, GRANTED_ELSEWHERE, PASS_MS, REGISTER_ALLOW } from "../src/recipes/bcpl-wsj.ts";
import { maskAll, type BrowseOutcome, type BrowseRequest } from "../src/browse/run.ts";
import type { RecipeContext, RefreshResult } from "../src/recipes/index.ts";
import { baseConfig, yaml, removeTestProfileDir, refuseIfQuiet, TEST_HEADLESS, TEARDOWN_MS } from "./helpers.ts";

const PROFILE = "e2ebcplwsj";
const CDP_PORT = 7901;
/** PerimeterX's block page as an API call gets it: its appId, its captcha element, its human check (shaped, invented ids). */
const PX_BODY = `<html><head><title>Access to this page has been denied</title></head><body><div id="px-captcha"></div><p>Press &amp; Hold to confirm you are a human (and not a bot).</p><script>window._pxAppId = "PXabc123"; /* PerimeterX */</script></body></html>`;
/** As a bot wall answers an XHR: a body naming its captcha host (shaped, not captured). */
const WALL_BODY = JSON.stringify({ url: "https://geo.captcha-delivery.com/captcha/?initialCid=dd-secret-value-2" });
const BARCODE_AS_PRINTED = "2 1234 5678 9012";
const BARCODE = BARCODE_AS_PRINTED.replace(/\s+/g, "");
const LIBRARY_PASSWORD = "fixture-library-xxxx";
const WSJ_EMAIL = "fixture-reader@example.test";
const WSJ_PASSWORD = "fixture-wsj-pass";
const logger = pino({ level: "silent" });

type Mode =
  | "ok"
  | "wrong-library"
  | "wrong-wsj"
  | "code"
  | "three-boxes"
  | "still-signed-out"
  | "late-render"
  | "late-sign-in"
  | "late-still-signed-out"
  | "create-form"
  | "create-form-stuck"
  | "needs-handoff"
  | "never-signed-in-page"
  | "sso-stuck"
  | "no-logout-line"
  | "verify-email"
  | "verify-email-two"
  | "welcome-back"
  | "welcome-other"
  | "hidden-boxes"
  | "fetch-user-slow"
  | "fetch-user-error"
  | "fetch-user-stuck"
  | "fetch-user-walled"
  | "fetch-user-px"
  | "split-302"
  | "split-page"
  | "split-unheld"
  | "split-script"
  | "split-text";
let mode: Mode = "ok";
let libraryAttempts: { barcode: string; password: string }[] = [];
let wsjAttempts: { email: string; password?: string }[] = [];
let registered: Record<string, string>[] = [];
let switched: string[] = [];
let server: Server;
let ssoServer: Server;
let origin: string;
/** Dow Jones's sign-in, on a host of its own as it is live (sso.accounts.dowjones.com): the same server on another port. */
let ssoOrigin: string;
/** Register pages served, by whether the library handed them over (?h=) or they were opened straight. */
let registerVisits: string[] = [];
/** What was pressed on Dow Jones's verify-email page. */
let verifyPresses: string[] = [];
/** Whether anything followed the terms label's own link. */
let termsVisits = 0;
/** Every request that reached the partner's paths or a redemption path: in the split, there must be none. */
let partnerHits: string[] = [];
/** Whether the fixture's article reads as the pass working (set by the fake hand-off). */
let fullArticle = false;
/**
 * WSJ attaches the pass to a session at sign-in (the reading the manager asked tested, plan db81b2d): the article reads in
 * full once the pass is granted and bcpl has signed in since; `signInCarries` false is the other reading, an account the
 * pass never reaches.
 */
let granted = false;
let signedInSinceGrant = false;
let signInCarries = true;
/** Whether the Dow Jones login page draws its box late, as the live one did on 3 November 2026. */
let lateLoginBox = false;
/** Whether the article page comes back before it has rendered, as the first live check met it. */
let thinArticle = false;
let esourceVisits = 0;
let supervisor: ChromeSupervisor;
let page: Page;

const html = (body: string) => `<!doctype html><html><head><title>x</title></head><body>${body}</body></html>`;
const LOGON = (said = "") =>
  html(`${said}<form method="post" action="/polaris/logon.aspx"><input type="text" id="textboxBarcodeUsername" name="barcode"><input type="password" id="textboxPassword" name="password"><input type="submit" id="buttonSubmit" value="Log In"></form>`);
/**
 * The signed-in register page as the owner's screenshot of 5 October 2026
 * shows it: still headed "Create Account", no box to type in, the two boxes,
 * REGISTER, and "Not <email>? Click Here to logout".
 */
const SIGNED_IN_FORM = (logoutLine = true, extra = "") =>
  `<h1>Create Account</h1><p>ACCESS The Wall Street Journal from anywhere</p><form method="post" action="/p/abc123/register">
    <label><input type="checkbox" name="marketing" checked> I would like to receive updates and special offers from Dow Jones</label>
    <label><input type="checkbox" name="terms"> By checking this box, I agree to the Terms of Use for The Wall Street Journal</label>${extra}
    <button type="submit">REGISTER</button></form>${logoutLine ? `<p>Not ${WSJ_EMAIL}? <a href="/logout">Click Here</a> to logout</p>` : ""}`;
/** The blank create form, as the live register page was on 6 October 2026: its SIGN IN submits it. */
const CREATE_FORM = () =>
  html(`<h1>Create Account</h1><form method="post" action="/p/abc123/register">
    <p>Already have an account? <button type="submit" formaction="/p/abc123/switch">SIGN IN</button></p>
    <label>First Name <input type="text" name="a"></label><label>Last Name <input type="text" name="b"></label>
    <label for="email">Email (username)</label><input type="email" id="email" name="c"><span>This will be your login id</span>
    <label>Password <input type="password" name="d"></label>
    <label><input type="checkbox" checked> I would like to receive updates and special offers from Dow Jones</label>
    <label><input type="checkbox"> By checking this box, I agree to the Terms of Use for The Wall Street Journal</label>
    <button type="submit">REGISTER</button></form>`);
const PASSWORD_PAGE = (said = "") =>
  html(`${said}<form method="post" action="/sso/password"><input type="password" name="password"><button type="submit">Sign In</button></form>`);

beforeAll(async () => {
  const handler: Parameters<typeof createServer>[1] = (request, response) => {
    const url = new URL(request.url ?? "/", "http://x");
    const cookie = request.headers.cookie ?? "";
    const read = () =>
      new Promise<URLSearchParams>((ok) => {
        let body = "";
        request.on("data", (c) => (body += c));
        request.on("end", () => ok(new URLSearchParams(body)));
      });
    const send = (body: string, setCookie?: string) =>
      response.writeHead(200, { "content-type": "text/html; charset=utf-8", ...(setCookie ? { "set-cookie": `${setCookie}; Path=/` } : {}) }).end(body);
    const go = (to: string, setCookie?: string) => response.writeHead(302, { location: to, ...(setCookie ? { "set-cookie": `${setCookie}; Path=/` } : {}) }).end();

    if (url.pathname === "/polaris/logon.aspx" && request.method === "GET") return send(/lib=1/.test(cookie) ? html("<p>Welcome back</p>") : LOGON());
    if (url.pathname === "/polaris/logon.aspx") {
      return void read().then((form) => {
        libraryAttempts.push({ barcode: form.get("barcode") ?? "", password: form.get("password") ?? "" });
        if (mode === "wrong-library" || form.get("password") !== LIBRARY_PASSWORD) return send(LOGON("<p>Invalid barcode or password</p>"));
        go("/polaris/home", "lib=1");
      });
    }
    if (url.pathname === "/polaris/home") return send(html("<p>Your account</p>"));
    if (url.pathname === "/confirmations/validation-wsj") {
      return send(html(`<main><h1>Enjoy Free Access to the Wall Street Journal</h1><p><a href="/polaris/Search/misc/esources.aspx?Target=1578">Create your account or log in as an existing user.</a></p></main>`));
    }
    // As live on 9 October 2026: the hand-off passes through a redemption path that carries the library's code.
    if (url.pathname.startsWith("/p/")) partnerHits.push(url.pathname);
    if (url.pathname === "/polaris/Search/misc/esources.aspx") esourceVisits++;
    // The split's two shapes of the catalog's last hop: a 302 to the partner, or a page that sends you there.
    if (url.pathname === "/polaris/Search/misc/esources.aspx" && mode.startsWith("split-")) return go(/lib=1/.test(cookie) ? "/polaris/Search/misc/esourceview.aspx?Target=1578" : "/polaris/logon.aspx");
    if (url.pathname === "/polaris/Search/misc/esourceview.aspx" && mode === "split-302") return go("/p/abc123/enter-redemption-code/RC9X7Y5Z3W");
    // A hop the recipe does not hold, redirecting to the partner: only the refusal stands between it and the wall.
    if (url.pathname === "/polaris/Search/misc/esourceview.aspx" && mode === "split-unheld") return go("/polaris/hop");
    if (url.pathname === "/polaris/hop") return go("/p/abc123/enter-redemption-code/RC9X7Y5Z3W");
    // The live esourceview (3 November 2026) answered 200 text/html with the address in none of href, meta or a "<"-free
    // script: these two are the forms it could have been in, a script with "<" in it and a hidden form value.
    if (url.pathname === "/polaris/Search/misc/esourceview.aspx" && mode === "split-script") {
      return send(html(`<script>if (1 < 2) { window.location.replace("${origin}/p/abc123/enter-redemption-code/RC9X7Y5Z3W"); }</script>`));
    }
    if (url.pathname === "/polaris/Search/misc/esourceview.aspx" && mode === "split-text") {
      return send(html(`<form method="post" action="/polaris/next"><input type="hidden" name="u" value="${origin}/p/abc123/enter-redemption-code/RC9X7Y5Z3W"></form>`));
    }
    if (url.pathname === "/polaris/Search/misc/esourceview.aspx" && mode === "split-page") {
      const target = `${origin}/p/abc123/enter-redemption-code/RC9X7Y5Z3W`;
      return send(html(`<meta http-equiv="refresh" content="0; url=${target}"><p>Redirecting… <a href="${target}">continue to WSJ</a></p>`));
    }
    // WSJ's own sign-out and home, as bcpl's signed-in www.wsj.com linked them on 3 November 2026 ("Sign Out", /client/logout).
    if (url.pathname === "/client/logout") return go("/", "wsj=; Max-Age=0");
    if (url.pathname === "/" && mode.startsWith("split-")) {
      return send(html(/wsj=1/.test(cookie) ? `<a href="/client/logout">Sign Out</a><p>The home page.</p>` : `<a href="${ssoOrigin}/sso/login?return=/">Sign In</a><p>The home page.</p>`));
    }
    // The day's front-page article: a teaser until the pass is on, the story after. Its path takes the form the store's
    // front_page_index for wsj recorded on 2026-11-03 (`/<section>/<slug>-<8 hex>`), not an idea of it (plan 0d6ddc5).
    // Its sizes take theirs from bcpl's recorded via.reader reads of www.wsj.com (events table, 9 Oct to 3 Nov 2026):
    // the teaser about 700 characters in 7 paragraphs on a page of about 7,300; the story about 7,500 in 28 on about
    // 16,000. A page that has not rendered is about 2,150, as the first live check met on 3 November.
    if (url.pathname === "/politics/the-story-a1b2c3d4") {
      if (thinArticle) return send(html(`<article><h1>The story</h1><p>${"Loading the story. ".repeat(20)}</p></article>`));
      const full = fullArticle || (granted && signedInSinceGrant && signInCarries);
      const paragraphs = full ? 28 : 7;
      const words = full ? "The full story goes on, sentence after sentence, as a subscriber reads it, with its reporting. ".repeat(3) : "A teaser line, before the paywall cuts in.";
      const sections = Array.from({ length: 120 }, (_, i) => `<li><a href="/section-${i}">Section number ${i} of the paper</a></li>`).join("");
      return send(
        html(`<nav><ul>${sections}</ul></nav><article><h1>The story</h1>${Array.from({ length: paragraphs }, (_, i) => `<p>Paragraph ${i + 1}. ${words}</p>`).join("")}</article><footer><ul>${sections}</ul></footer>`),
      );
    }
    if (url.pathname === "/polaris/Search/misc/esources.aspx") return go(/lib=1/.test(cookie) ? "/p/abc123/enter-redemption-code/RC9X7Y5Z3W" : "/polaris/logon.aspx");
    // As live on 10 October 2026: signed in, with a pass already running, the hand-off ends on /welcome-back.
    // As live from 28 October 2026: the redemption path goes through fetch-user, which moves on by script, late or not at all.
    if (url.pathname === "/p/abc123/enter-redemption-code/RC9X7Y5Z3W" && mode.startsWith("fetch-user-")) return go("/p/abc123/fetch-user");
    if (url.pathname === "/p/abc123/fetch-user") {
      const next =
        mode === "fetch-user-slow"
          ? `setTimeout(() => location.replace("/p/abc123/register?h=library"), 7000);`
          : mode === "fetch-user-error"
            ? `setTimeout(() => location.replace("/p/abc123/error"), 1000);`
            : mode === "fetch-user-walled" || mode === "fetch-user-px"
              ? `fetch("/p/api/account/isEligible", { headers: { "x-csrf-token": "xxxx-secret-value" } }).finally(() => setTimeout(() => location.replace("/p/abc123/error"), 300));`
              : "";
      return send(html(`<h1>Welcome</h1><p>We are processing your request</p><script>fetch("/p/abc123/api/user?token=T0K3N123456").catch(() => {});${next}</script>`));
    }
    if (url.pathname === "/p/abc123/api/user") return response.writeHead(500).end();
    // As a bot wall answers an XHR: 403, its own header, a body naming its captcha host (shaped, not captured).
    // As PerimeterX's block answered the partner's API on 3 November 2026: 403 with its page (shaped, not captured).
    if (url.pathname === "/p/api/account/isEligible" && mode === "fetch-user-px") {
      return response
        .writeHead(403, { "content-type": "text/html", "set-cookie": "_pxhd=px-secret-value; Path=/" })
        .end(PX_BODY);
    }
    if (url.pathname === "/p/api/account/isEligible") {
      return response
        .writeHead(403, { "content-type": "application/json", "x-datadome": "protected", "x-dd-b": "dd-secret-value-1" })
        .end(WALL_BODY);
    }
    if (url.pathname === "/p/abc123/error") return send(html(`<h1>Something went wrong</h1><h2>Page not found.</h2><p>Please try again or contact Dow Jones</p>`));
    if (url.pathname === "/p/abc123/enter-redemption-code/RC9X7Y5Z3W") return go(mode.startsWith("welcome-") && /wsj=1/.test(cookie) ? "/p/abc123/welcome-back" : "/p/abc123/register?h=library");
    if (url.pathname === "/p/abc123/loginCallback") return send(html(`<p>Signing you in…</p>`));
    if (url.pathname === "/p/abc123/welcome-back") {
      // As live on 10 October 2026, 09:14Z, with an invented name: the pass already running. Or, in welcome-other, words this run does not know.
      const words =
        mode === "welcome-other"
          ? `<p>Choose a plan to keep reading. Signed in as ${WSJ_EMAIL}.</p><button type="button">SUBSCRIBE</button>`
          : `<p>Looks like you already have a subscription...</p><a href="https://www.wsj.com/">OK, LET'S GO</a>`;
      return send(html(`<img alt="WSJ" src="data:,"><h1>Welcome Back, Zelda</h1>${words}<p>Not Zelda? <a href="/logout">Click Here</a> to logout.</p>`));
    }
    if (url.pathname === "/p/abc123/register" && request.method === "GET") {
      // As the live page was on 5 October 2026: the boxes and REGISTER are there signed out too, beside SIGN IN;
      // marketing is pre-checked and terms is not.
      const handedOver = url.searchParams.get("h") === "library";
      registerVisits.push(handedOver ? "library" : "straight");
      const signedIn = /wsj=1/.test(cookie) && mode !== "still-signed-out" && mode !== "late-still-signed-out";
      // Hypothesis (b) of the 20:09Z pass: signed in, the register page opened straight is the blank create form;
      // only the library's hand-off shows the signed-in page. Or it never does.
      if ((mode === "needs-handoff" && !(signedIn && handedOver)) || mode === "never-signed-in-page") return send(CREATE_FORM());
      if (mode === "no-logout-line" && signedIn) return send(html(SIGNED_IN_FORM(false)));
      if (mode === "hidden-boxes" && signedIn) {
        // As live on 16 October 2026: each box a hidden input behind a styled label; the terms label holds a link.
        const hidden = `style="position:absolute;opacity:0;width:0;height:0;margin:0"`;
        return send(
          html(`<h1>Create Account</h1><p>ACCESS The Wall Street Journal from anywhere</p><form method="post" action="/p/abc123/register">
            <input type="checkbox" name="marketing" id="multipleMarketing-0" checked ${hidden}><label for="multipleMarketing-0"><span class="box"></span> I would like to receive updates and special offers from Dow Jones</label>
            <input type="checkbox" name="terms" id="multiplePrivacyPolicy-0" title="WSJ Subscriber Agreement" aria-checked="false" ${hidden}><label for="multiplePrivacyPolicy-0"><span class="box"></span> By checking this box, I agree to the <a href="/terms">Terms of Use</a> for The Wall Street Journal</label>
            <button type="submit">REGISTER</button></form><p>Not ${WSJ_EMAIL}? <a href="/logout">Click Here</a> to logout</p>`),
        );
      }
      if (mode === "late-still-signed-out" && /wsj=1/.test(cookie)) {
        // Signed in, but the page draws SIGN IN again a moment after REGISTER: the guard must still see it.
        return send(html(`<div id="head"></div>${SIGNED_IN_FORM()}<script>setTimeout(() => { document.getElementById("head").innerHTML = '<button type="button">SIGN IN</button>'; }, 2500);</script>`));
      }
      if (mode === "late-sign-in" && !signedIn) {
        // As the live page did on the third run: REGISTER and the boxes first, SIGN IN 2.5 s later.
        return send(html(`<div id="head"></div><form method="post" action="/p/abc123/register"><label><input type="checkbox" name="marketing" checked> I would like to receive updates and special offers from Dow Jones</label><label><input type="checkbox" name="terms"> By checking this box, I agree to the Terms of Use for The Wall Street Journal</label><button type="submit">REGISTER</button></form><script>setTimeout(() => { document.getElementById("head").innerHTML = '<button type="button" onclick="location.href=\\'${ssoOrigin}/sso/login?return=/p/abc123/register\\'">SIGN IN</button>'; }, 2500);</script>`));
      }
      if (mode === "late-render" && !signedIn) {
        // As the live page did on the second run: drawn by script, a moment after the address arrives.
        return send(html(`<div id="app"></div><script>setTimeout(() => { document.getElementById("app").innerHTML = '<button type="button" onclick="location.href=\\'${ssoOrigin}/sso/login?return=/p/abc123/register\\'">SIGN IN</button><form method="post" action="/p/abc123/register"><label><input type="checkbox" name="marketing" checked> I would like to receive updates and special offers from Dow Jones</label><label><input type="checkbox" name="terms"> By checking this box, I agree to the Terms of Use for The Wall Street Journal</label><button type="submit">REGISTER</button></form>'; }, 1200);</script>`));
      }
      const third = mode === "three-boxes" ? `<label><input type="checkbox" name="partners" checked> Share my details with partners</label>` : "";
      if (mode.startsWith("create-form") && !signedIn) {
        // As the live page was on 6 October: it makes accounts and its SIGN IN submits it. Its boxes carry neutral
        // names here (none of the create-only ones), only so the switch shows what was typed in them.
        return send(CREATE_FORM());
      }
      if (signedIn) return send(html(SIGNED_IN_FORM(true, third)));
      return send(
        html(`<button type="button" onclick="location.href='${ssoOrigin}/sso/login?return=/p/abc123/register'">SIGN IN</button>
          <form method="post" action="/p/abc123/register">
          <label><input type="checkbox" name="marketing" checked> I would like to receive updates and special offers from Dow Jones</label>
          <label><input type="checkbox" name="terms"> By checking this box, I agree to the Terms of Use for The Wall Street Journal</label>${third}
          <button type="submit">REGISTER</button></form>`),
      );
    }
    if (url.pathname === "/p/abc123/switch") {
      // What the create form's SIGN IN sends: whatever its boxes held. Recorded, then on to the sign-in.
      return void read().then((form) => {
        switched.push([...form.values()].join("|"));
        go(mode === "create-form-stuck" ? "/p/abc123/register" : `${ssoOrigin}/sso/login?return=/p/abc123/register`);
      });
    }
    if (url.pathname === "/p/abc123/register") {
      return void read().then((form) => {
        registered.push(Object.fromEntries(form.entries()));
        send(html(`<h1>You now have access to The Wall Street Journal</h1><p>Your access will expire on October 8, 2026.</p>`));
      });
    }
    if (url.pathname === "/terms") {
      termsVisits++;
      return send(html("<p>Terms of Use</p>"));
    }
    if (url.pathname === "/sso/send-verification") {
      verifyPresses.push("send");
      return send(html("<p>Sent.</p>"));
    }
    if (url.pathname === "/sso/continue") {
      verifyPresses.push("continue");
      return go(`${origin}/p/abc123/register`);
    }
    if (url.pathname === "/sso/login" && lateLoginBox) {
      // As bcpl read it live on 3 November 2026 (/login-page): one input, name="emailOrUsername", no type,
      // autocomplete="username webauthn", drawn by the page's script after the document has loaded.
      return send(
        html(`<div id="app"></div><script>setTimeout(() => { document.getElementById("app").innerHTML = '<form method="post" action="/sso/email"><input name="emailOrUsername" id="emailOrUsername-form-item" autocomplete="username webauthn"><button type="submit">Continue</button></form>'; }, 1500);</script>`),
      );
    }
    if (url.pathname === "/sso/login") {
      return send(html(`<form method="post" action="/sso/email"><input type="email" name="username"><button type="submit">Continue</button></form><button type="button">Sign in with Google</button>`));
    }
    if (url.pathname === "/sso/email") {
      return void read().then((form) => {
        wsjAttempts.push({ email: form.get("username") ?? form.get("emailOrUsername") ?? "" });
        if (mode === "code") return send(html(`<p>Enter the code we sent you.</p><input name="code" inputmode="numeric" autocomplete="one-time-code">`));
        send(PASSWORD_PAGE());
      });
    }
    if (url.pathname === "/sso/password") {
      return void read().then((form) => {
        wsjAttempts[wsjAttempts.length - 1]!.password = form.get("password") ?? "";
        if (mode === "wrong-wsj" || form.get("password") !== WSJ_PASSWORD) return send(PASSWORD_PAGE("<p>Incorrect password, try again.</p>"));
        // Case (a) of the 20:09Z pass: the password box goes, and the sign-in never moves on.
        if (mode === "verify-email" || mode === "verify-email-two") {
          // As live on 9 October 2026: the password taken, then this page on the sign-in's own host; no inputs.
          const onward = `<form method="get" action="/sso/continue"><button type="submit">Continue to WSJ</button></form>`;
          return send(
            html(`<p>Verify your Email Address</p><p>Please verify your email address to ensure you are able to receive important information regarding your account.</p>
              <form method="post" action="/sso/send-verification"><button type="submit">Send Verification Email</button></form>${onward}${mode === "verify-email-two" ? onward : ""}
              <p>Your sign-in credentials can be used across all Dow Jones and affiliated products.</p>`),
            "wsj=1",
          );
        }
        if (mode === "sso-stuck") {
          // What the stop must now describe: a heading, a frame from elsewhere, an input, and words with the email and a code in them.
          return send(
            html(`<h1>Verify it's you</h1><p>We sent a code to ${WSJ_EMAIL}; reference 12345678.</p><input type="hidden" name="t" value="x"><input type="text" name="otp-ish" aria-label="six digits"><iframe src="${origin}/challenge/frame?session=abc&token=def" width="300" height="80"></iframe>`),
            "wsj=1",
          );
        }
        // Live on 10 October the sign-in landed on the partner's loginCallback, not its register page.
        if (mode.startsWith("split-")) {
          signedInSinceGrant = granted;
          return go(`${origin}/`, "wsj=1");
        }
        go(mode.startsWith("welcome-") ? `${origin}/p/abc123/loginCallback` : `${origin}/p/abc123/register`, "wsj=1");
      });
    }
    response.writeHead(404).end();
  };
  server = createServer(handler);
  ssoServer = createServer(handler);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  await new Promise<void>((r) => ssoServer.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  ssoOrigin = `http://127.0.0.1:${(ssoServer.address() as AddressInfo).port}`;

  refuseIfQuiet();
  const doc = baseConfig() as Record<string, unknown>;
  doc["profiles"] = [{ id: PROFILE, class: "anon", cdp_port: CDP_PORT }];
  supervisor = new ChromeSupervisor({ profile: parseConfig(yaml(doc)).profiles[0]!, logger, windowIndex: 17, headless: TEST_HEADLESS });
  await supervisor.start();
  const browser = supervisor.browser!;
  const context = browser.contexts()[0] ?? (await browser.newContext());
  await context.route("**/*", (route) => (route.request().url().startsWith(origin) || route.request().url().startsWith(ssoOrigin) ? route.continue() : route.abort("blockedbyclient")));
  page = await context.newPage();
}, 120_000);

afterAll(async () => {
  await page?.close().catch(() => undefined);
  await supervisor?.stop().catch(() => undefined);
  await removeTestProfileDir(supervisor.userDataDir);
  await closeServer(server);
  await closeServer(ssoServer);
}, TEARDOWN_MS);

beforeEach(async () => {
  mode = "ok";
  libraryAttempts = [];
  wsjAttempts = [];
  registered = [];
  switched = [];
  registerVisits = [];
  verifyPresses = [];
  termsVisits = 0;
  partnerHits = [];
  fullArticle = false;
  granted = false;
  signedInSinceGrant = false;
  signInCarries = true;
  lateLoginBox = false;
  thinArticle = false;
  esourceVisits = 0;
  await page.context().clearCookies();
});

const said: string[] = [];
/** The step log's fields beside each line, for the hops. */
const logged: { msg: string; fields: Record<string, unknown> }[] = [];
/** The split's extras: a fake browse leg, the refresh state before the run, the front page's links. */
interface SplitOptions {
  browse?: (request: BrowseRequest) => Promise<BrowseOutcome> | null;
  previous?: { expires_at: string | null; last_at: string | null; hold?: RenewalHold };
  links?: string[];
  params?: Record<string, string>;
}
async function run(register?: string, split?: SplitOptions): Promise<{ result: RefreshResult; steps: string[] }> {
  const steps: string[] = [];
  said.length = 0;
  logged.length = 0;
  const context = {
    page,
    params: { catalog_url: `${origin}/polaris/logon.aspx`, validation_url: `${origin}/confirmations/validation-wsj`, ...(register ? { register } : {}), ...(split ? { wsj_origin: origin } : {}), ...(split?.params ?? {}) },
    secrets: { library_card: BARCODE_AS_PRINTED, library_password: LIBRARY_PASSWORD, wsj_email: WSJ_EMAIL, wsj_password: WSJ_PASSWORD },
    classify: () => null,
    logger: {
      info: (fields: Record<string, unknown>, msg: string) => {
        said.push(msg);
        logged.push({ msg, fields });
      },
      warn: () => {},
      error: () => {},
      debug: () => {},
    },
    step: (name: string) => steps.push(name),
    focusStolen: () => {},
    stepTimeoutMs: 5_000,
    ...(split
      ? {
          browse: split.browse,
          previous: split.previous ?? { expires_at: null, last_at: null },
          frontPageLinks: (source: string) => (source === "wsj" ? (split.links ?? [`${origin}/politics/the-story-a1b2c3d4`]) : []),
        }
      : {}),
  } as unknown as RecipeContext;
  return { result: await bcplWsj.run(context), steps };
}

/** The browse runner as the recipe meets it: a call that renews the pass and answers as the schema asks, masked as the runner masks. */
function handOff(over: Partial<BrowseOutcome> = {}, renews = true): { asked: BrowseRequest[]; browse: (request: BrowseRequest) => Promise<BrowseOutcome> } {
  const asked: BrowseRequest[] = [];
  return {
    asked,
    browse: async (request) => {
      asked.push(request);
      if (renews) granted = true;
      const opened = /Open (\S+) in a NEW tab/.exec(request.prompt)?.[1] ?? "";
      const outcome: BrowseOutcome = {
        ok: true,
        failure: null,
        device: "db0cc7a0-d179-440f-bcd2-dc6e2c38a262",
        listed: [],
        // As the live answer of 3 November 2026, 19:36Z: the register page, then "Redemption Successful", then wsj.com.
        answer: renews
          ? { final_url: "https://www.wsj.com/", headings: ["Create Account", "Redemption Successful", "WSJ ONLINE"], pressed: "Ticked the Terms of Use box, then pressed REGISTER once.", stopped_because: `The redemption finished after ${opened}.`, partner_requests: [] }
          : { final_url: opened.replace(/\/enter-redemption-code\/.*/, "/register"), headings: ["Create Account"], pressed: null, stopped_because: `stopped on the register page after ${opened}`, partner_requests: [] },
        pages: [{ url: opened, title: null, at: new Date().toISOString() }],
        actions: [{ at: new Date().toISOString(), tool: "navigate", target: opened, ok: true }],
        steps: 12,
        usage: null,
        modelUsage: null,
        webSearches: null,
        model: "claude-sonnet-5-5",
        terminalReason: "completed",
        permissionDenials: [],
        tabsLeftOpen: [],
        effort: 2,
        ms: 60_000,
        ...over,
      };
      return maskAll(outcome, request.secrets ?? []);
    },
  };
}

/** Nothing of the code or the WSJ credentials, nor their encodings, in anything the run wrote or returned. */
function noCodeIn(result: RefreshResult): void {
  for (const written of [logged, said, result]) {
    for (const secret of ["RC9X7Y5Z3W", WSJ_PASSWORD, WSJ_EMAIL]) {
      expect(JSON.stringify(written)).not.toContain(secret);
      expect(JSON.stringify(written)).not.toContain(encodeURIComponent(secret));
    }
  }
}

describe("the split hand-off: the catalog here, the partner in the owner's own Chrome (3 November 2026)", () => {
  for (const [shape, held] of [
    ["split-302", { status: 302, location: true, href: false, meta: false, script: false, body_text: false }],
    ["split-page", { status: 200, location: false, href: true, meta: true, script: false, body_text: false }],
    ["split-script", { status: 200, location: false, href: false, meta: false, script: true, body_text: false }],
    ["split-text", { status: 200, location: false, href: false, meta: false, script: false, body_text: true }],
  ] as const) {
    it(`holds the catalog's last hop (${shape === "split-302" ? "a 302" : "a page with a meta refresh and a link"}), hands the address to the owner's Chrome, and never sends this browser to the partner`, async () => {
      mode = shape;
      const leg = handOff();
      const started = Date.now();
      const { result, steps } = await run("press", { browse: leg.browse });
      expect(result).toMatchObject({ ok: true, recheck_in_ms: CHECK_EVERY_MS, detail: expect.stringMatching(/^renewed through the owner's Chrome \(pressed: Ticked the Terms of Use box, then pressed REGISTER once\.; ended on www\.wsj\.com\/\) and confirmed on bcpl after a fresh WSJ sign-in: an article read \d+ characters, 28 paragraph\(s\) of \d+$/) });
      expect(Date.parse((result as { expires_at: string }).expires_at) - started).toBeGreaterThanOrEqual(PASS_MS - 1_000);
      // Confirmed on bcpl: WSJ's own sign-out, the Dow Jones sign-in with the configured secrets, the read (plan 436dfc9).
      expect(steps).toEqual(["catalog-login", "entitlement", "validation", "hand-off", "wsj-sign-out", "wsj-sign-in", "entitlement"]);
      // This browser never asked the partner for anything, and the code was not spent here.
      expect(partnerHits).toEqual([]);
      expect(wsjAttempts).toEqual([{ email: WSJ_EMAIL, password: WSJ_PASSWORD }]);
      // The owner's Chrome got exactly the address, with the code to mask.
      expect(leg.asked).toHaveLength(1);
      expect(leg.asked[0]!.prompt).toContain(`1. Open ${origin}/p/abc123/enter-redemption-code/RC9X7Y5Z3W in a NEW tab.`);
      // The code, and WSJ's own credentials for its own sign-in in the owner's Chrome, each masked by name (plan 436dfc9).
      expect(leg.asked[0]!.secrets).toEqual(["RC9X7Y5Z3W", { value: WSJ_EMAIL, as: "<e-mail>" }, { value: WSJ_PASSWORD, as: "<password>" }]);
      expect(leg.asked[0]!.prompt).toContain(`If WSJ asks you to sign in, enter this e-mail: ${WSJ_EMAIL} and this password: ${WSJ_PASSWORD} in WSJ's own sign-in form and continue.`);
      expect(leg.asked[0]!.prompt).toContain("Stop at once, without typing or pressing anything, at any other credential ask (a library card, a 2-step code, a passkey, a payment page)");
      expect(leg.asked[0]!.prompt).not.toContain(BARCODE);
      expect(leg.asked[0]!.prompt).not.toContain(LIBRARY_PASSWORD);
      expect(leg.asked[0]!).toMatchObject({ effort: 2, hosts: ["wsj.com", "dowjones.com"], maxSteps: 40 });
      expect(leg.asked[0]!.prompt).toContain("untick the updates box, tick the terms box, and press REGISTER.");
      expect(leg.asked[0]!.prompt).toContain("Press REGISTER again at most once more, and only while the same signed-in register page still shows its REGISTER and no such line; never a third time.");
      // The owner's authorisation of the press, on this call (card w3, plan a7d58bf).
      expect(leg.asked[0]!.autoModeAllow).toBe(REGISTER_ALLOW);
      expect(leg.asked[0]!.prompt).toContain("Never judge whose account a page is from anything you know about the owner or about the account you run under");
      // Which shape the hop was, by booleans.
      expect(logged.find((l) => l.msg === "the catalog's hand-off, held")!.fields).toMatchObject({ held: expect.objectContaining(held), targets: 1 });
      const checks = logged.filter((l) => l.msg === "the entitlement check").map((l) => l.fields);
      expect(checks).toEqual([expect.objectContaining({ renewed: false, paragraphs: 7 }), expect.objectContaining({ renewed: true, paragraphs: 28 })]);
      for (const check of checks) expect(check["page_characters"]).toBeGreaterThan(4_000);
      noCodeIn(result);
    }, 120_000);
  }

  it("ends after the check, with nothing sent to WSJ, while the pass holds inside its 72 hours", async () => {
    mode = "split-302";
    fullArticle = true;
    const expires = new Date(Date.now() + 40 * 3_600_000).toISOString();
    const leg = handOff();
    const { result, steps } = await run("press", { browse: leg.browse, previous: { expires_at: expires, last_at: null } });
    expect(result).toEqual({ ok: true, expires_at: expires, recheck_in_ms: CHECK_EVERY_MS, detail: expect.stringMatching(/^the pass holds: an article read \d+ characters, 28 paragraph\(s\) of \d+; nothing sent to WSJ$/) });
    expect(steps).toEqual(["catalog-login", "entitlement"]);
    expect(leg.asked).toEqual([]);
    expect(esourceVisits).toBe(0);
  }, 120_000);

  it("renews when 72 hours have passed since the last redemption, though the article still reads", async () => {
    mode = "split-302";
    fullArticle = true;
    const leg = handOff();
    const { result } = await run("press", { browse: leg.browse, previous: { expires_at: new Date(Date.now() - 60_000).toISOString(), last_at: null } });
    expect(result).toMatchObject({ ok: true, detail: expect.stringMatching(/^renewed through the owner's Chrome .* and confirmed on bcpl after a fresh WSJ sign-in: /) });
    expect(leg.asked).toHaveLength(1);
    expect(partnerHits).toEqual([]);
  }, 120_000);

  it("stops quietly and asks to tell the owner once when the owner's Chrome did not renew it, with the code masked", async () => {
    mode = "split-page";
    const failed = handOff({ ok: false, failure: "before_device: tabs_context_mcp before the owner's Chrome was in use", answer: null }, false);
    const { result } = await run("press", { browse: failed.browse });
    expect(result).toEqual({
      ok: false,
      reason: "step_failed",
      step: "hand-off",
      detail: expect.stringMatching(/^renewing the pass through the owner's Chrome did not take: the browse call stopped \(before_device: tabs_context_mcp before the owner's Chrome was in use\); an article read \d+ characters, 7 paragraph\(s\) of \d+; pressed, no answer$/),
      quiet: true,
      notifyOnce: { title: "onebrowser: WSJ through the library needs a hand", body: expect.stringContaining("did not take: the browse call stopped"), during: "renewing the pass through the owner's Chrome did not take" },
    });
    expect(partnerHits).toEqual([]);

    const refused = handOff({ permissionDenials: [{ tool_name: "mcp__claude-in-chrome__form_input", tool_use_id: "toolu_x", tool_input: {} }] }, false);
    const { result: denied } = await run("press", { browse: refused.browse });
    expect(denied).toMatchObject({ ok: false, step: "hand-off", detail: expect.stringContaining("; 1 action(s) refused (form_input); ended on") });

    const unrenewed = handOff({}, false);
    const { result: still } = await run("press", { browse: unrenewed.browse });
    expect(still).toMatchObject({ ok: false, step: "hand-off", quiet: true, detail: expect.stringMatching(/^renewing the pass through the owner's Chrome did not take: stopped on the register page after .*<code>.*; ended on 127\.0\.0\.1:\d+\/p\/abc123\/register; an article read \d+ characters, 7 paragraph\(s\) of \d+; not pressed$/) });
    noCodeIn(still);
  }, 120_000);

  it("signs in afresh when a check inside the 72 hours reads the teaser, and holds when the story then reads", async () => {
    mode = "split-302";
    granted = true;
    const expires = new Date(Date.now() + 66 * 3_600_000).toISOString();
    const leg = handOff();
    const { result, steps } = await run("press", { browse: leg.browse, previous: { expires_at: expires, last_at: new Date(Date.now() - 6 * 3_600_000).toISOString() } });
    expect(result).toEqual({ ok: true, expires_at: expires, recheck_in_ms: CHECK_EVERY_MS, detail: expect.stringMatching(/^the pass holds after a fresh WSJ sign-in: an article read \d+ characters, 28 paragraph\(s\) of \d+; nothing sent to WSJ$/) });
    expect(steps).toEqual(["catalog-login", "entitlement", "wsj-sign-out", "wsj-sign-in", "entitlement"]);
    expect(leg.asked).toEqual([]);
    expect(esourceVisits).toBe(0);
    expect(partnerHits).toEqual([]);
  }, 120_000);

  for (const [when, previous] of [
    ["after a success answer", null],
    ["inside the 72 hours", { expires_at: new Date(Date.now() + 66 * 3_600_000).toISOString(), last_at: new Date(Date.now() - 6 * 3_600_000).toISOString() }],
  ] as const) {
    it(`names the stop when bcpl still reads the teaser after a fresh WSJ sign-in ${when}, tells the owner once, and holds the leg`, async () => {
      mode = "split-302";
      signInCarries = false;
      if (previous) granted = true;
      const leg = handOff();
      const started = Date.now();
      const { result, steps } = await run("press", { browse: leg.browse, ...(previous ? { previous } : {}) });
      expect(result).toEqual({
        ok: false,
        reason: "step_failed",
        step: "entitlement",
        // Inside a pass with no hand-off run it is said of this computer's own session only (card RF1).
        detail: previous
          ? expect.stringMatching(/^the pass was redeemed in the owner's Chrome but bcpl's own WSJ sign-in does not carry it: an article read \d+ characters, 7 paragraph\(s\) of \d+; renewal held from now on this node \(its own session; the other node is not told\); nothing sent to WSJ$/)
          : expect.stringMatching(/^the pass was redeemed in the owner's Chrome but bcpl's own WSJ sign-in does not carry it: an article read \d+ characters, 7 paragraph\(s\) of \d+; renewal held from now; nothing sent to WSJ$/),
        quiet: true,
        notifyOnce: { title: "onebrowser: WSJ through the library needs a hand", body: expect.stringContaining("after signing in to WSJ afresh"), during: GRANTED_ELSEWHERE },
        // The stop begins the hold; after a success answer the code is spent, so it carries the pass's new end too (cards LC4, RF1, WR1).
        ...(previous ? { beginsHold: "local" } : { beginsHold: true, redeemed: { expires_at: expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/) } }),
      });
      if (!previous) expect(Date.parse((result as { redeemed: { expires_at: string } }).redeemed.expires_at) - started).toBeGreaterThanOrEqual(PASS_MS - 1_000);
      expect(steps.slice(-3)).toEqual(["wsj-sign-out", "wsj-sign-in", "entitlement"]);
      expect(leg.asked).toHaveLength(previous ? 0 : 1);
      expect(partnerHits).toEqual([]);
    }, 120_000);
  }

  it("waits for a Dow Jones login box drawn late, typed once with the configured secrets (the live login page, 3 November 2026)", async () => {
    mode = "split-302";
    lateLoginBox = true;
    const leg = handOff();
    const { result, steps } = await run("press", { browse: leg.browse });
    expect(result).toMatchObject({ ok: true, detail: expect.stringMatching(/and confirmed on bcpl after a fresh WSJ sign-in: /) });
    expect(steps.slice(-3)).toEqual(["wsj-sign-out", "wsj-sign-in", "entitlement"]);
    expect(wsjAttempts).toEqual([{ email: WSJ_EMAIL, password: WSJ_PASSWORD }]);
    noCodeIn(result);
  }, 120_000);

  it("signs in afresh once when the manager's wsj_resign_in_at is later than the last run, and not again after", async () => {
    mode = "split-302";
    granted = true;
    const expires = new Date(Date.now() + 40 * 3_600_000).toISOString();
    const leg = handOff();
    const asked = new Date(Date.now() - 60_000).toISOString();
    const { result, steps } = await run("press", { browse: leg.browse, params: { wsj_resign_in_at: asked }, previous: { expires_at: expires, last_at: new Date(Date.now() - 3_600_000).toISOString() } });
    expect(steps).toEqual(["catalog-login", "wsj-sign-out", "wsj-sign-in", "entitlement"]);
    expect(result).toMatchObject({ ok: true, detail: expect.stringMatching(/^the pass holds after a fresh WSJ sign-in: /) });
    // The same word, older than the last run now: no sign-in.
    const { steps: next } = await run("press", { browse: leg.browse, params: { wsj_resign_in_at: asked }, previous: { expires_at: expires, last_at: new Date().toISOString() } });
    expect(next).toEqual(["catalog-login", "entitlement"]);
    expect(leg.asked).toEqual([]);
  }, 120_000);

  it("holds the leg after that stop, past the 72 hours, until the owner's word is set later than it", async () => {
    mode = "split-302";
    const stopped = new Date(Date.now() - 80 * 3_600_000).toISOString();
    const previous = { expires_at: new Date(Date.now() - 8 * 3_600_000).toISOString(), last_at: stopped, hold: { ran_at: new Date(Date.now() - 86 * 3_600_000).toISOString(), held_since: stopped, cleared_at: null } };

    const held = handOff();
    const { result } = await run("press", { browse: held.browse, previous });
    expect(result).toMatchObject({ ok: false, step: "entitlement", quiet: true, detail: expect.stringMatching(/; renewal held until hand_off_cleared_at is set; nothing sent to WSJ$/) });
    expect(held.asked).toEqual([]);

    // A word older than the stop does not count.
    const stale = handOff();
    await run("press", { browse: stale.browse, previous, params: { hand_off_cleared_at: new Date(Date.now() - 90 * 3_600_000).toISOString() } });
    expect(stale.asked).toEqual([]);

    const cleared = handOff();
    const { result: after } = await run("press", { browse: cleared.browse, previous, params: { hand_off_cleared_at: new Date(Date.now() - 60_000).toISOString() } });
    expect(cleared.asked).toHaveLength(1);
    expect(after).toMatchObject({ ok: true, detail: expect.stringMatching(/^renewed through the owner's Chrome .* and confirmed on bcpl after a fresh WSJ sign-in: /) });
    expect(partnerHits).toEqual([]);
  }, 120_000);

  it("refuses a redirect to the partner from a hop it does not hold, so nothing reaches the wall, and stops by name", async () => {
    mode = "split-unheld";
    const leg = handOff();
    const { result } = await run("press", { browse: leg.browse });
    expect(result).toMatchObject({ ok: false, step: "validation", quiet: true, detail: "the catalog's hand-off gave no partner address and went on to the partner, refused 1 time(s); nothing sent to WSJ" });
    expect(partnerHits).toEqual([]);
    expect(leg.asked).toEqual([]);
    expect(logged.find((l) => l.msg === "the catalog's hand-off, held")!.fields).toMatchObject({ held: null, targets: 0, refused: 1 });
    noCodeIn(result);
  }, 120_000);

  it("does not call a page that has not rendered enough renewed, and sends nothing to WSJ (the first live check, 3 November 2026)", async () => {
    mode = "split-302";
    thinArticle = true;
    const leg = handOff();
    const { result } = await run("press", { browse: leg.browse });
    expect(result).toMatchObject({ ok: false, step: "entitlement", quiet: true, detail: expect.stringMatching(/^the article did not render enough to judge the pass \(\d+ characters on the page, under 4000\); nothing sent to WSJ$/) });
    expect(leg.asked).toEqual([]);
    expect(esourceVisits).toBe(0);
  }, 120_000);

  it("stops quietly, sending nothing to WSJ, when the front page has no article to check with", async () => {
    mode = "split-302";
    const leg = handOff();
    const { result } = await run("press", { browse: leg.browse, links: [`${origin}/news/section`] });
    expect(result).toMatchObject({ ok: false, step: "entitlement", quiet: true, detail: "no article in the wsj front page's latest read, and none carried from the last holder, to check the pass with; nothing sent to WSJ" });
    expect(leg.asked).toEqual([]);
    expect(esourceVisits).toBe(0);
  }, 120_000);
});

describe("WSJ through the Baltimore County library", () => {
  it("signs in to the catalog and to WSJ once each, unticks marketing, keeps terms, presses REGISTER, and reads the expiry", async () => {
    // The signed-in page is headed "Create Account", as the live one is: the words alone refuse nothing.
    const { result, steps } = await run("press");
    // The confirmation's own words recorded, masked as every stop's are.
    expect(result).toMatchObject({
      ok: true,
      expires_at: "2026-10-09T03:59:59.000Z",
      detail: 'registered. The page shows: headings "You now have access to The Wall Street Journal"; inputs none; frames from nowhere; text "You now have access to The Wall Street Journal Your access will expire on October 8, 2026."',
    });
    expect(libraryAttempts).toEqual([{ barcode: BARCODE, password: LIBRARY_PASSWORD }]);
    expect(wsjAttempts).toEqual([{ email: WSJ_EMAIL, password: WSJ_PASSWORD }]);
    // An unchecked box is not sent: marketing off, terms on.
    expect(registered).toEqual([{ terms: "on" }]);
    expect(steps).toEqual(["catalog-login", "validation", "wsj-sign-in", "register", "confirm"]);
  }, 90_000);

  it("stops before REGISTER unless told to press, and says what the boxes were", async () => {
    const { result } = await run();
    expect(result).toMatchObject({
      ok: false,
      reason: "step_failed",
      step: "register",
      detail: expect.stringMatching(/stopped before REGISTER, as configured \(register: absent\) — boxes: \[x\] "I would like to receive updates and special offers from Dow[^"]*"; \[ \] "By checking this box, I agree to the Terms of Use for The Wa/),
    });
    expect(registered).toEqual([]);
  }, 90_000);

  it("hands a rejected library password to the owner after one attempt", async () => {
    mode = "wrong-library";
    const { result } = await run("press");
    expect(result).toMatchObject({ ok: false, reason: "login_required", step: "catalog-login", detail: expect.stringMatching(/rejected the barcode or password \("Invalid"\)/) });
    expect(libraryAttempts).toHaveLength(1);
    expect(wsjAttempts).toEqual([]);
  }, 90_000);

  it("hands a rejected WSJ password, or a code, to the owner after one attempt, and registers nothing", async () => {
    mode = "wrong-wsj";
    const wrong = await run("press");
    expect(wrong.result).toMatchObject({ ok: false, reason: "login_required", step: "wsj-sign-in", detail: expect.stringMatching(/did not accept that email and password/) });
    expect(wsjAttempts).toHaveLength(1);
    mode = "code";
    wsjAttempts = [];
    await page.context().clearCookies();
    const code = await run("press");
    expect(code.result).toMatchObject({ ok: false, reason: "login_required", step: "wsj-sign-in", detail: expect.stringMatching(/asked for a code/) });
    expect(wsjAttempts).toEqual([{ email: WSJ_EMAIL }]);
    expect(registered).toEqual([]);
  }, 120_000);

  /** The first live run's lesson: the boxes are there signed out, and REGISTER signed out is a new account. */
  it("signs in although the boxes are already showing, and never presses REGISTER while SIGN IN is still offered", async () => {
    const stop = await run();
    expect(wsjAttempts).toEqual([{ email: WSJ_EMAIL, password: WSJ_PASSWORD }]);
    expect(stop.result).toMatchObject({ step: "register", detail: expect.stringMatching(/stopped before REGISTER/) });
    mode = "still-signed-out";
    wsjAttempts = [];
    await page.context().clearCookies();
    const still = await run("press");
    expect(still.result).toMatchObject({ ok: false, reason: "login_required", step: "register", detail: expect.stringMatching(/still offers SIGN IN.*nothing pressed/) });
    expect(registered).toEqual([]);
  }, 120_000);

  /** The second live run: the page drew its SIGN IN after the address arrived, and the sign-in was skipped. */
  it("waits for the register page to be drawn before deciding who is signed in", async () => {
    mode = "late-render";
    const { result } = await run("press");
    expect(wsjAttempts).toEqual([{ email: WSJ_EMAIL, password: WSJ_PASSWORD }]);
    expect(result).toMatchObject({ ok: true, detail: expect.stringMatching(/^registered\. The page shows: /) });
    expect(registered).toEqual([{ terms: "on" }]);
  }, 120_000);

  /** The third live run: REGISTER first, SIGN IN a separate render after it. */
  it("never presses REGISTER when SIGN IN draws a moment after it, at the last look too", async () => {
    mode = "late-still-signed-out";
    const { result } = await run("press");
    expect(result).toMatchObject({ ok: false, reason: "login_required", step: "register", detail: expect.stringMatching(/still offers SIGN IN.*nothing pressed/) });
    expect(registered).toEqual([]);
  }, 120_000);

  it("gives SIGN IN its seconds to appear after REGISTER before taking the page as signed in", async () => {
    mode = "late-sign-in";
    const { result } = await run("press");
    expect(wsjAttempts).toEqual([{ email: WSJ_EMAIL, password: WSJ_PASSWORD }]);
    expect(result).toMatchObject({ ok: true, detail: expect.stringMatching(/^registered\. The page shows: /) });
  }, 120_000);

  /** 6 October 2026: the live register page makes accounts, and the run typed into it. Never again. */
  it("types nothing into a page that makes accounts: presses its SIGN IN empty, and signs in where it is asked to", async () => {
    mode = "create-form";
    const { result } = await run();
    // The create form's SIGN IN went once, with every box empty.
    expect(switched).toEqual(["|||"]);
    expect(switched.join()).not.toContain(WSJ_EMAIL);
    expect(switched.join()).not.toContain(WSJ_PASSWORD);
    // The credentials went to the sign-in, once.
    expect(wsjAttempts).toEqual([{ email: WSJ_EMAIL, password: WSJ_PASSWORD }]);
    expect(result).toMatchObject({ step: "register", detail: expect.stringMatching(/stopped before REGISTER/) });
    expect(registered).toEqual([]);
    // The step log names the form it judged, and where it typed.
    expect(said).toContain("the page makes accounts: pressing its existing user's SIGN IN, with nothing typed");
    expect(said).toContain("a sign-in page that makes no accounts: typing the email");
  }, 120_000);

  it("hands over, having typed nothing, when SIGN IN on the page that makes accounts leads back to it", async () => {
    mode = "create-form-stuck";
    const { result } = await run("press");
    // The hand-over names the page and what it saw there.
    expect(result).toMatchObject({ ok: false, reason: "login_required", step: "wsj-sign-in", detail: expect.stringMatching(/did not lead to a sign-in form: 127\.0\.0\.1:\d+\/p\/abc123\/register still shows boxes for a name \("First Name a", "Last Name b"\); nothing was typed/) });
    expect(switched.join()).not.toContain(WSJ_EMAIL);
    expect(wsjAttempts).toEqual([]);
    expect(registered).toEqual([]);
  }, 120_000);

  /** The 20:09Z pass, 6 October 2026: the sign-in went through Dow Jones and the partner page still made accounts. */
  it("after signing in, comes back through the library's link, and says every hop by host and path", async () => {
    mode = "needs-handoff";
    const { result } = await run("press");
    expect(result).toMatchObject({ ok: true, detail: expect.stringMatching(/^registered\. The page shows: /) });
    expect(registered).toEqual([{ terms: "on" }]);
    // One sign-in, typed only into Dow Jones's page; the create form's SIGN IN pressed once, empty.
    expect(wsjAttempts).toEqual([{ email: WSJ_EMAIL, password: WSJ_PASSWORD }]);
    expect(switched).toEqual(["|||"]);
    // The library's register page, the one the sign-in sent it to, then the library's again.
    expect(registerVisits).toEqual(["library", "straight", "library"]);
    const landed = logged.find((l) => l.msg === "signed in to Dow Jones: left the sign-in page and landed")!;
    expect(landed.fields["page"]).toMatch(/^127\.0\.0\.1:\d+\/p\/abc123\/register$/);
    expect(landed.fields["hops"]).toEqual([expect.stringMatching(/\/sso\/password$/), expect.stringMatching(/\/p\/abc123\/register$/)]);
    const library = logged.filter((l) => l.msg === "the library's link, hop by hop");
    expect(library).toHaveLength(2);
    for (const hop of library) {
      expect(hop.fields["hops"]).toEqual([
        expect.stringMatching(/\/polaris\/Search\/misc\/esources\.aspx$/),
        expect.stringMatching(/\/p\/abc123\/enter-redemption-code\/<code>$/),
        expect.stringMatching(/\/p\/abc123\/register$/),
      ]);
    }
    // The redemption code never reaches a log line; the partner's numbers and words do.
    expect(JSON.stringify(logged)).not.toContain("RC9X7Y5Z3W");
    // Host and path only: no query, which may carry a token, in any line.
    expect(JSON.stringify(logged)).not.toMatch(/\?(h|Target|return)=/);
  }, 120_000);

  it("waits out fetch-user past a step's time, logs how the partner page settled by host and path only, and goes on to register", async () => {
    mode = "fetch-user-slow";
    const { result } = await run("press");
    expect(result).toMatchObject({ ok: true, detail: expect.stringMatching(/^registered\./) });
    const settled = logged.filter((l) => l.msg === "the partner page after the library's hand-off");
    expect(settled[0]!.fields).toMatchObject({ step: "validation", final: expect.stringMatching(/\/p\/abc123\/register$/), settled: true, through_fetch_user: true });
    // Past the 5 s step, inside its three: fetch-user moved on at 7 s.
    expect(settled[0]!.fields["last_moved_ms"]).toBeGreaterThan(5_000);
    expect(settled[0]!.fields["waited_ms"]).toBeLessThan(15_000);
    expect(settled[0]!.fields["failed"]).toEqual(expect.arrayContaining([expect.stringMatching(/^fetch 127\.0\.0\.1:\d+\/p\/abc123\/api\/user \(HTTP 500\)$/)]));
    expect(JSON.stringify(logged)).not.toContain("RC9X7Y5Z3W");
    expect(JSON.stringify(logged)).not.toContain("T0K3N123456");
  }, 120_000);

  it("names fetch-user's Page not found and ends the run quietly: nothing pressed, nothing for the owner to sign in to", async () => {
    mode = "fetch-user-error";
    const { result } = await run("press");
    expect(result).toEqual({
      ok: false,
      reason: "step_failed",
      step: "validation",
      detail: expect.stringMatching(/^WSJ's partner page answered Page not found after the library's hand-off \(127\.0\.0\.1:\d+\/p\/abc123\/error\); nothing pressed$/),
      url: expect.stringMatching(/\/p\/abc123\/error$/),
      quiet: true,
    });
    expect(wsjAttempts).toEqual([]);
    expect(registered).toEqual([]);
  }, 120_000);

  it("names what refused the partner page's API by its header names and two booleans, never a value or the body", async () => {
    mode = "fetch-user-walled";
    const { result } = await run("press");
    expect(result).toMatchObject({ ok: false, quiet: true, step: "validation" });
    const settled = logged.find((l) => l.msg === "the partner page after the library's hand-off")!;
    expect(settled.fields["refusals"]).toEqual(
      expect.arrayContaining([
        {
          request: expect.stringMatching(/^127\.0\.0\.1:\d+\/p\/api\/account\/isEligible$/),
          status: 403,
          headers: expect.arrayContaining(["content-type", "x-datadome", "x-dd-b"]),
          captcha_delivery: true,
          datadome: false,
          content_type: true,
          body_length: WALL_BODY.length,
          // The DataDome-shaped body names its captcha host, so "captcha" is true and nothing of PerimeterX is.
          body_has: {
            px: false,
            perimeterx: false,
            _pxhd: false,
            "px-captcha": false,
            blocked: false,
            denied: false,
            human: false,
            captcha: true,
            appid: false,
            eligib: false,
            already: false,
            expire: false,
            redeem: false,
            forbidden: false,
            csrf: false,
            token: false,
            session: false,
          },
        },
        // fetch-user's own call, a plain 500 with no wall's marks; Chrome has no body to give for its empty one.
        {
          request: expect.stringMatching(/\/p\/abc123\/api\/user$/),
          status: 500,
          headers: expect.any(Array),
          captcha_delivery: false,
          datadome: false,
          content_type: false,
          // The owner's Chrome says it has none (null); Chromium 1243 on Linux gives the empty one (0).
          body_length: expect.toBeOneOf([null, 0]),
          body_has: expect.objectContaining({ token: false }),
        },
      ]),
    );
    expect(settled.fields["refusals"]).toHaveLength(2);
    // Neither a header's value nor anything from the body reaches the log.
    expect(JSON.stringify(logged)).not.toContain("dd-secret-value");
    expect(JSON.stringify(logged)).not.toContain("protected");
    // Only the partner's own paths: the favicon's 404 is not among them.
    expect((settled.fields["refusals"] as { request: string }[]).every((r) => /\/p\//.test(r.request))).toBe(true);
  }, 120_000);

  it("names PerimeterX's block on the partner's API, quietly, asking to tell the owner once, and logs the hand-off's requests by name only", async () => {
    mode = "fetch-user-px";
    const { result } = await run("press");
    expect(result).toEqual({
      ok: false,
      reason: "step_failed",
      step: "validation",
      detail: expect.stringMatching(/^WSJ's bot defence refused the partner page's call \(127\.0\.0\.1:\d+\/p\/api\/account\/isEligible; ended on 127\.0\.0\.1:\d+\/p\/abc123\/error\); nothing pressed$/),
      url: expect.stringMatching(/\/p\/abc123\/error$/),
      quiet: true,
      notifyOnce: { title: "onebrowser: WSJ through the library needs a hand", body: expect.stringContaining("not live yet"), during: "WSJ's bot defence refused the partner page's call" },
    });
    expect(wsjAttempts).toEqual([]);
    expect(registered).toEqual([]);
    const settled = logged.find((l) => l.msg === "the partner page after the library's hand-off")!;
    expect(settled.fields["refusals"]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ status: 403, body_has: expect.objectContaining({ perimeterx: true, "px-captcha": true, human: true, denied: true, eligib: false }) }),
        expect.objectContaining({ status: 500 }),
      ]),
    );
    expect(settled.fields["refusals"]).toHaveLength(2);
    const requests = logged.find((l) => l.msg === "the partner page's requests, by name")!;
    const eligible = (requests.fields["requests"] as { request: string }[]).find((r) => /\/p\/api\/account\/isEligible$/.test(r.request));
    expect(eligible).toMatchObject({
      method: "GET",
      type: "fetch",
      status: 403,
      headers: expect.arrayContaining(["cookie", "referer", "x-csrf-token"]),
      cookies: expect.arrayContaining(["lib"]),
      set_cookies: ["_pxhd"],
      api: { origin: false, referer: true, x_requested_with: false, csrf: true },
    });
    expect(requests.fields["requests_seen"]).toBeGreaterThanOrEqual(3);
    // Names only: no cookie's, header's or body's value reaches the log.
    for (const secret of ["px-secret-value", "xxxx-secret-value", "PXabc123", "RC9X7Y5Z3W", "T0K3N123456"]) expect(JSON.stringify(logged)).not.toContain(secret);
  }, 120_000);

  it("gives fetch-user three steps' time and no more, then names it and ends quietly as /error does (2 November 2026)", async () => {
    mode = "fetch-user-stuck";
    const { result } = await run("press");
    expect(result).toEqual({
      ok: false,
      reason: "step_failed",
      step: "validation",
      detail: expect.stringMatching(/^WSJ's partner page did not get past processing the library's hand-off \(127\.0\.0\.1:\d+\/p\/abc123\/fetch-user\); nothing pressed$/),
      url: expect.stringMatching(/\/p\/abc123\/fetch-user$/),
      quiet: true,
    });
    expect(wsjAttempts).toEqual([]);
    expect(registered).toEqual([]);
    const settled = logged.find((l) => l.msg === "the partner page after the library's hand-off")!;
    expect(settled.fields).toMatchObject({ final: expect.stringMatching(/\/p\/abc123\/fetch-user$/), settled: false, through_fetch_user: true });
    expect(settled.fields["failed"]).toEqual(expect.arrayContaining([expect.stringMatching(/\/p\/abc123\/api\/user \(HTTP 500\)$/)]));
    expect(settled.fields["waited_ms"]).toBeGreaterThanOrEqual(15_000);
    expect(settled.fields["waited_ms"]).toBeLessThan(17_000);
  }, 120_000);

  it("stops, having typed nothing there, when the partner page still makes accounts after the sign-in and the library's link", async () => {
    mode = "never-signed-in-page";
    const { result } = await run("press");
    expect(result).toMatchObject({
      ok: false,
      reason: "login_required",
      step: "wsj-sign-in",
      detail: expect.stringMatching(/^signed in to Dow Jones, but the partner page still makes accounts \(boxes for a name \("First Name a", "Last Name b"\)\) at 127\.0\.0\.1:\d+\/p\/abc123\/register, after coming back through the library's link; nothing typed there, nothing pressed\.$/),
    });
    expect(wsjAttempts).toEqual([{ email: WSJ_EMAIL, password: WSJ_PASSWORD }]);
    expect(switched).toEqual(["|||"]);
    expect(registered).toEqual([]);
  }, 120_000);

  it("does not take a vanished password box for a sign-in: the page must leave the sign-in's host", async () => {
    mode = "sso-stuck";
    const { result } = await run("press");
    expect(result).toMatchObject({ ok: false, reason: "login_required", step: "wsj-sign-in", detail: expect.stringMatching(/took the password and stayed on 127\.0\.0\.1:\d+\/sso\/password after one attempt/) });
    expect(wsjAttempts).toHaveLength(1);
    // And says what the page showed: its heading, its inputs, where its frames come from, its words; masked.
    const detail = (result as { detail: string }).detail;
    expect(detail).toMatch(/The page shows: headings "Verify it's you"; inputs text; frames from 127\.0\.0\.1:\d+; text "Verify it's you We sent a code to <secret>; reference <number>\."/);
    expect(detail).not.toContain(WSJ_EMAIL);
    expect(detail).not.toContain("12345678");
    expect(detail).not.toMatch(/session=|token=|\/challenge\/frame/);
    expect(registered).toEqual([]);
  }, 120_000);

  it("presses REGISTER only on the signed-in page: never on one without its \"Not …? Click Here to logout\" line", async () => {
    mode = "no-logout-line";
    const { result } = await run("press");
    expect(result).toMatchObject({ ok: false, reason: "login_required", step: "register", detail: expect.stringMatching(/this is not the signed-in register page \(it has no "Not …\? Click Here to logout" line\), so REGISTER is not pressed/) });
    expect(registered).toEqual([]);
  }, 120_000);

  /** 9 October 2026, 21:12Z: the password taken, then "Verify your Email Address"; the owner pressed "Continue to WSJ". */
  it("on Dow Jones's verify-email page presses only \"Continue to WSJ\", once, and goes on to the register page", async () => {
    mode = "verify-email";
    const { result } = await run();
    expect(verifyPresses).toEqual(["continue"]);
    expect(wsjAttempts).toEqual([{ email: WSJ_EMAIL, password: WSJ_PASSWORD }]);
    expect(result).toMatchObject({ step: "register", detail: expect.stringMatching(/stopped before REGISTER/) });
    expect(registered).toEqual([]);
    expect(said).toContain('Dow Jones asks to verify the email address: pressing its one "Continue to WSJ", nothing else');
    expect(said).toContain("signed in to Dow Jones: left the sign-in page and landed");
  }, 120_000);

  it("presses nothing on the verify-email page when its way on is not exactly one control", async () => {
    mode = "verify-email-two";
    const { result } = await run("press");
    expect(result).toMatchObject({ ok: false, reason: "login_required", step: "wsj-sign-in", detail: expect.stringMatching(/asks to verify the email address and offers no single way on: found 2 controls.*nothing pressed/) });
    expect(verifyPresses).toEqual([]);
    expect(registered).toEqual([]);
  }, 120_000);

  /** 10 October 2026, 09:14Z: the owner's pass from the evening before still running. */
  it("takes \"already have a subscription\" on the hand-off's welcome-back page as the pass still active: nothing pressed, a look again in 12 h", async () => {
    mode = "welcome-back";
    const { result } = await run("press");
    expect(result).toEqual({
      ok: true,
      recheck_in_ms: 12 * 3_600_000,
      detail: expect.stringMatching(/^pass still active: the library's link led to 127\.0\.0\.1:\d+\/p\/abc123\/welcome-back, which says the account already has a subscription; nothing pressed; looking again in 12 h$/),
    });
    expect(registered).toEqual([]);
    expect(said).toContain("the pass is still active: the library's link says the account already has a subscription; nothing pressed");
  }, 120_000);

  it("says what a page that is not the register page shows, with the account holder's name masked, and presses nothing", async () => {
    mode = "welcome-other";
    const { result } = await run("press");
    expect(result).toMatchObject({
      ok: false,
      reason: "step_failed",
      step: "wsj-sign-in",
      detail: expect.stringMatching(/led to 127\.0\.0\.1:\d+\/p\/abc123\/welcome-back, not a WSJ register page; nothing pressed\. The page shows: headings "Welcome Back, <name>"; inputs none; frames from nowhere; text "Welcome Back, <name> Choose a plan to keep reading\. Signed in as <secret>\. SUBSCRIBE Not <name>\? Click Here to logout\."/),
    });
    const detail = (result as { detail: string }).detail;
    expect(detail).not.toContain(WSJ_EMAIL);
    expect(detail).not.toContain("Zelda");
    expect(registered).toEqual([]);
  }, 120_000);

  /** 16 October 2026, the first pass in press mode: the live boxes are hidden inputs, and check() waited out its 30 s. */
  it("sets hidden boxes behind their labels — marketing off, terms on — without following the terms label's link, then presses REGISTER", async () => {
    mode = "hidden-boxes";
    const { result } = await run("press");
    expect(result).toMatchObject({ ok: true, detail: expect.stringMatching(/^registered\. The page shows: /) });
    // An unchecked box is not sent: marketing off, terms on.
    expect(registered).toEqual([{ terms: "on" }]);
    expect(termsVisits).toBe(0);
  }, 120_000);

  it("presses nothing when the register page has boxes other than the two it knows", async () => {
    mode = "three-boxes";
    const { result } = await run("press");
    expect(result).toMatchObject({ ok: false, reason: "step_failed", step: "register", detail: expect.stringMatching(/not the two expected/) });
    expect(registered).toEqual([]);
  }, 90_000);
});
