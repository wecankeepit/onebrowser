/**
 * Condé Nast's "continue with the same account" (the manager's ruling, 30 October 2026), against a local replay in a
 * real Chrome. Nothing here touches wired.com or condenast.com.
 *
 * Pinned: the one button pressed once, nothing typed and no secret read; a visit that is not sent to select-account
 * pressed nothing; a password form, a code, a box to type in, a puzzle or a second control handed to the owner.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { pino } from "pino";
import type { Page } from "playwright-core";
import { ChromeSupervisor } from "../src/chrome/supervisor.ts";
import { parseConfig } from "../src/config/load.ts";
import { closeServer } from "../src/api/server.ts";
import { classify } from "../src/challenge/classify.ts";
import { condeNastContinue } from "../src/recipes/condenast.ts";
import type { RecipeContext, RefreshResult } from "../src/recipes/index.ts";
import { baseConfig, yaml, removeTestProfileDir, refuseIfQuiet, TEST_HEADLESS, TEARDOWN_MS } from "./helpers.ts";

const PROFILE = "e2econdenast";
const CDP_PORT = 7909;
const logger = pino({ level: "silent" });

type Mode = "select" | "signed-in" | "password" | "two-buttons" | "box" | "puzzle" | "stays";
let mode: Mode = "select";
let presses = 0;
let server: Server;
let origin: string;
let supervisor: ChromeSupervisor;
let page: Page;

const BADGE = `<div class="grecaptcha-badge" style="width: 256px; height: 60px; position: fixed; bottom: 14px; right: -186px;"><iframe title="reCAPTCHA" width="256" height="60" src="https://www.google.com/recaptcha/enterprise/anchor?ar=1&amp;k=key&amp;size=invisible&amp;badge=bottomright"></iframe></div>`;
const PUZZLE = `<iframe title="recaptcha challenge" width="400" height="580" src="https://www.google.com/recaptcha/enterprise/bframe?k=key"></iframe>`;
const page_ = (title: string, body: string) => `<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`;
const PATH = "/interaction/abc123/select-account";

function selectAccount(): string {
  const button = `<button type="submit">Continue with same account</button>`;
  const extra = mode === "two-buttons" ? `<button type="button">Continue with same account</button>` : mode === "box" ? `<input type="email" name="email">` : mode === "puzzle" ? PUZZLE : "";
  return page_(
    "Select an account",
    `<main><h1>Select an account</h1><p>You're already signed in to WIRED with the email reader@example.test. Would you like to continue with the same account?</p>` +
      `<form method="post" action="${PATH}">${button}${extra}</form></main>${BADGE}`,
  );
}

beforeAll(async () => {
  server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://x");
    const signedIn = /wired_session=1/.test(request.headers.cookie ?? "");
    const send = (body: string) => response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(body);
    if (url.pathname === "/") {
      if (signedIn || mode === "signed-in") return send(page_("WIRED", `<header><nav><a href="/account/profile">My Account</a></nav></header><main>Stories</main>`));
      if (mode === "password") return response.writeHead(302, { location: "/account/sign-in" }).end();
      return response.writeHead(302, { location: `${PATH}?xid=x&prompt=select_account%20consent` }).end();
    }
    if (url.pathname === "/account/sign-in") return send(page_("Sign in", `<form><input type="email" name="email"><input type="password" name="password"><button>Sign in</button></form>`));
    if (url.pathname === PATH && request.method === "GET") return send(selectAccount());
    if (url.pathname === PATH && request.method === "POST") {
      presses += 1;
      if (mode === "stays") return send(selectAccount());
      return response.writeHead(302, { location: "/", "set-cookie": "wired_session=1; Path=/" }).end();
    }
    response.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  refuseIfQuiet();
  const doc = baseConfig() as Record<string, unknown>;
  doc["profiles"] = [{ id: PROFILE, class: "anon", cdp_port: CDP_PORT }];
  supervisor = new ChromeSupervisor({ profile: parseConfig(yaml(doc)).profiles[0]!, logger, windowIndex: 24, headless: TEST_HEADLESS });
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
  mode = "select";
  presses = 0;
  await page.context().clearCookies();
});

async function run(): Promise<{ result: RefreshResult; steps: string[] }> {
  const steps: string[] = [];
  // The profile's own rules, as the daemon hands them over: wired's login_urls name the account host.
  const facts = { class: "subs", login_urls: [`${origin}/account/sign-in*`, `${origin}/interaction/*`] } as const;
  const context = {
    page,
    params: {},
    // A recipe that reads none: a getter would throw if it did.
    get secrets(): never {
      throw new Error("the condenast recipe read a secret");
    },
    classify: (snapshot: Parameters<typeof classify>[0]) => classify(snapshot, facts),
    logger,
    step: (name: string) => steps.push(name),
    focusStolen: () => {},
    stepTimeoutMs: 4_000,
  } as unknown as RecipeContext;
  return { result: await condeNastContinue({ home: `${origin}/` }).run(context), steps };
}

describe("Condé Nast's select-account page", () => {
  it("presses Continue with same account once, types nothing, and lands back on the site", async () => {
    const { result, steps } = await run();
    expect(result).toMatchObject({ ok: true, detail: expect.stringMatching(/^continued as the same account .*landed on 127\.0\.0\.1:\d+\/$/) });
    expect(presses).toBe(1);
    expect(steps).toEqual(["check", "select-account", "answer"]);
  }, 60_000);

  it("presses nothing when the site is not sent there, and does not call the lapse fixed (6 December 2026)", async () => {
    mode = "signed-in";
    const { result, steps } = await run();
    expect(result).toMatchObject({ ok: false, reason: "login_required", step: "check", detail: expect.stringMatching(/no select-account page.*nothing was pressed/) });
    expect(presses).toBe(0);
    expect(steps).toEqual(["check"]);
  }, 60_000);

  it.each([
    ["password", "check", /asked for a password/],
    ["two-buttons", "select-account", /found 2 controls/],
    ["box", "select-account", /box\(es\) to type in/],
    ["puzzle", "select-account", /has a captcha on it/],
    ["stays", "answer", /still there after/],
  ] as const)("hands %s to the owner at %s, pressing nothing more", async (which, step, words) => {
    mode = which;
    const { result } = await run();
    expect(result).toMatchObject({ ok: false, reason: "login_required", step, detail: expect.stringMatching(words) });
    expect(presses).toBe(which === "stays" ? 1 : 0);
  }, 60_000);
});
