/**
 * Wall Street Journal access through a Baltimore County Public Library card,
 * M32 (5 October 2026), modelled on pgcmls-nytimes.
 *
 * The sequence, as the owner does it by hand:
 *
 *   1. Sign in to the library catalog (Polaris) with the card's barcode, no
 *      spaces, and its password.
 *   2. Open bcpl.info's Wall Street Journal page and follow "Create your
 *      account or log in as an existing user." — a catalog e-resource link
 *      that hands the patron to partner.wsj.com/p/<id>/register.
 *   3. There, sign in as the existing WSJ user (never create an account): the
 *      page's own SIGN IN, with nothing typed, to Dow Jones's sign-in page;
 *      the email and password only there. It has worked once the page has
 *      left the sign-in's host and settled; where it landed is logged.
 *      Unless it landed on the signed-in register page, back through the
 *      library's link (step 2 again), every hop logged by host and path.
 *   4. The signed-in register page — still headed "Create Account" (the
 *      owner's screenshot, 5 October 2026), but with no box to type in and
 *      a "Not <email>? Click Here to logout" line — shows two boxes, marketing
 *      updates (pre-checked) and the terms of use (not pre-checked): untick
 *      marketing, tick terms, press REGISTER. No other page is ever pressed.
 *   5. Read when the 72-hour pass runs out, so the next run comes before it.
 *
 * **Terms.** Pressing REGISTER accepts WSJ's terms. The owner excepted this
 * recipe alone from the rule that terms are accepted only on their typed word
 * (plan, 5 October 2026: the pass expires every three days, so the whole of it is automated, including the
 * re-redemption"). The press is still gated by `params.register`: anything but
 * `press` stops at the register page and reports what is on it, which is how
 * the first live run measures steps 3 and 4 before anyone accepts anything.
 *
 * **Measured, on anon, 5 October 2026, nothing typed:** the catalog logon is
 * Polaris, as PGCMLS's is (`#textboxBarcodeUsername`, `#textboxPassword`,
 * `#buttonSubmit`); bcpl.info/confirmations/validation-wsj carries one link
 * reading "Create your account or log in as an existing user." to the catalog's
 * esources.aspx?Target=1578. What partner.wsj.com shows after that cannot be
 * seen without the library's sign-in, so steps 3 and 4 are written from the
 * owner's description and fail by name, towards the owner, on anything
 * they do not recognise: a code, a captcha, a form that only creates an
 * account, a control that is not exactly one.
 *
 * Every page is told apart by what is on it and by its path, never by its host,
 * so the whole sequence can be replayed locally (test/bcpl-wsj-recipe.e2e.test.ts).
 */
import { checkInsteadOfField } from "./check-frame.ts";
import { HAND_OFF_CLEARED_PARAM, renewalHeld } from "./renewal-hold.ts";
import { articleToCheck, ENTITLEMENT_SOURCE, isEntitlementArticle } from "./entitlement-article.ts";
export { isEntitlementArticle };
import type { Locator, Page, Response } from "playwright-core";
import { parseExpiry } from "./expiry.ts";
import { HAND_OFF_NOT_TOLD, blocked, CODE_SEGMENT, couldNotOpen, loginRequired, redactUrl, NOT_PRESSED, PRESS_NOT_TOLD, pressedWords, redeemedFailure, registerRecipe, stepFailed, type Recipe, type RecipeContext, type RefreshResult } from "./index.ts";
import { fillChecked, hasPasswordField, PASSWORD_FIELD, passwordFields, settleBeforeSubmit } from "./typing.ts";
import type { BrowseOutcome } from "../browse/run.ts";
import { readerExpression, type ReaderExtraction } from "../via/reader.ts";
import { settleOnContent } from "../via/fetch.ts";

const STAKES = "a run of failed sign-ins can lock the library card or the WSJ account";

const CARD_FIELDS = ["#textboxBarcodeUsername", 'input[name*="barcode" i]', 'input[id*="barcode" i]'];
const CATALOG_SUBMIT = ["#buttonSubmit", 'input[type="submit"][value*="log in" i]', 'button:has-text("Log In")'];
const CATALOG_ERRORS = /invalid|incorrect|not\s+recognized|try\s+again|unable\s+to\s+log/i;

/** The validation page's one link, by its own words. */
const VALIDATION_LINK = /create your account or log in as an existing user/i;

/**
 * The Dow Jones e-mail box. Live on 3 November 2026 (bcpl, sso.accounts.dowjones.com/login-page): one input,
 * name="emailOrUsername", no type, autocomplete="username webauthn" — matched by name, and by the autocomplete token.
 */
const EMAIL_FIELDS = ['input[type="email"]', 'input[name="username" i]', 'input[name*="email" i]', 'input[autocomplete~="username"]', 'input[autocomplete="email"]'];
/** The existing user's way in, on the register page, by its words. */
const EXISTING_USER = /^(already (have|a)[^?]*\?\s*)?(sign|log)\s*in$/i;
const CONTINUE = /^continue( with password)?$/i;
/** The page Dow Jones shows after an accepted password while the account's email is unverified, and its one way on. */
const VERIFY_EMAIL = /verify your email address/i;
const CONTINUE_TO_WSJ = /^continue to wsj$/i;
const SIGN_IN = /^(sign|log)\s*in$/i;
/** Never pressed, wherever it sits: another way in, or making a new account. */
const NEVER_PRESS = /google|apple|facebook|create|sign\s*up|new account|magic|link|code/i;
const CODE_STEP = 'input[autocomplete="one-time-code"],input[name*="code" i],input[inputmode="numeric"]';
const WSJ_ERRORS = /(incorrect|invalid|does\s+not\s+match|doesn'?t\s+match|could\s*n'?o?t\s+find|no\s+account|try\s+again|wrong)/i;
/** A form that only makes an account: a second password, or name boxes and no sign-in. */
const CREATE_ONLY = 'input[name*="confirm" i][type="password"],input[name*="firstname" i],input[name*="first_name" i],input[autocomplete="given-name"]';

/** A box is about marketing, or about the terms, by the words beside it. */
const TERMS = /terms|agree|subscriber agreement|privacy (policy|notice)/i;
const MARKETING = /market|update|offer|promot|newsletter|special|email me|news and/i;

/** Where the library's hand-off ends for an account whose pass is already running, and what it says there. */
const WELCOME_BACK_PATH = /\/p\/[^/]+\/welcome-back(\/|$)/i;
const ALREADY_ACTIVE = /already have a subscription/i;
/** How soon to look again at a pass found already active, its end unknown: 12 h (manager's ruling). */
export const WELCOME_BACK_RECHECK_MS = 12 * 3_600_000;

/** The register page's path: partner.wsj.com/p/<id>/register. */
const REGISTER_PATH = /\/p\/[^/]+\/register(\/|$)/i;
const ACTIVATED = /(you('| ha)ve|you now have|enjoy) [^.]{0,40}\baccess|successfully (registered|activated)|access (is )?(now )?(active|granted)|welcome to the wall street journal/i;

const SETTLE_MS = 15_000;

/**
 * WSJ's partner page since 26–28 October 2026: enter-redemption-code no longer goes straight to /register but through
 * /p/<id>/fetch-user ("Welcome · We are processing your request", no inputs), which nine 6-hourly runs from 28 Oct
 * left after the 30 s step wait, seven still on it and two on /p/<id>/error ("Something went wrong · Page not found").
 * So fetch-user is a page in between, given IN_BETWEEN_STEPS steps' time (90 s) to settle on register, welcome-back
 * or error (the manager's ruling, 30 October 2026); the wait is measured and logged, for the next ruling.
 */
const FETCH_USER_PATH = /\/p\/[^/]+\/fetch-user(\/|$)/i;
const PARTNER_ERROR_PATH = /\/p\/[^/]+\/error(\/|$)/i;
const SETTLED_PATHS = [REGISTER_PATH, WELCOME_BACK_PATH, PARTNER_ERROR_PATH];
export const IN_BETWEEN_STEPS = 3;
export const PARTNER_PAGE_NOT_FOUND = "WSJ's partner page answered Page not found after the library's hand-off";
/** fetch-user that never settles: the same partner failure as /error (the manager's ruling, 2 November 2026). */
export const PARTNER_STUCK = "WSJ's partner page did not get past processing the library's hand-off";
/**
 * The partner app's calls answered by PerimeterX's block page (3 November 2026: perimeterx, px-captcha, appid, human
 * and captcha in both 403 bodies, none of the app's own words). A bot defence the daemon never answers: named, unraised,
 * and told to the owner once per lapse.
 */
export const BOT_DEFENCE = "WSJ's bot defence refused the partner page's call";
export const BOT_DEFENCE_NOTICE = {
  title: "onebrowser: WSJ through the library needs a hand",
  body: "WSJ's bot defence refused the partner page's calls from bcpl's browser, so the library's WSJ pass is not being renewed there. Renewing it through your own Chrome is not live yet.",
  during: BOT_DEFENCE,
};
/** A refusal whose body is PerimeterX's block page, by the two marks only its page carries. */
export const byBotDefence = (refusal: PartnerRefusal): boolean => refusal.body_has.perimeterx || refusal.body_has["px-captcha"];
/** The partner site's own paths: its pages and its API (`/p/api/account/isEligible`, measured 30 October 2026). */
const PARTNER_API_PATH = /^\/p\//;
/** How long a refusal's body is waited for before it is judged without it. */
const REFUSAL_BODY_MS = 3_000;

export interface PartnerRefusal {
  /** Host and path, a code segment masked. */
  request: string;
  status: number;
  /** The response's header names, sorted; never a value. */
  headers: string[];
  /** Whether the body names DataDome's captcha host, or DataDome. */
  captcha_delivery: boolean;
  datadome: boolean;
  /** Whether the response named a content-type header at all. */
  content_type: boolean;
  /** The body's length in characters; null when none came in REFUSAL_BODY_MS. */
  body_length: number | null;
  /** Whether the lower-cased body holds each of REFUSAL_BODY_WORDS. */
  body_has: Record<RefusalBodyWord, boolean>;
}

/**
 * What a refusal's body is read for (the manager's rulings, 3 November 2026), as substrings of the lower-cased body:
 * first PerimeterX's marks, since bcpl's partner.wsj.com jar holds only its `_pxhd` and the two DataDome tests read
 * false on all six 403s; then the partner app's own reasons. Booleans and a length only; no text is kept. "px" alone
 * is also true of any page with CSS pixel sizes; perimeterx, _pxhd, px-captcha and appid are the telling ones.
 */
export const REFUSAL_BODY_WORDS = [
  "px",
  "perimeterx",
  "_pxhd",
  "px-captcha",
  "blocked",
  "denied",
  "human",
  "captcha",
  "appid",
  "eligib",
  "already",
  "expire",
  "redeem",
  "forbidden",
  "csrf",
  "token",
  "session",
] as const;
export type RefusalBodyWord = (typeof REFUSAL_BODY_WORDS)[number];

/** A refusal's body as its length and booleans; null is a body that never came. */
export function refusalBody(body: string | null): Pick<PartnerRefusal, "captcha_delivery" | "datadome" | "body_length" | "body_has"> {
  const lower = (body ?? "").toLowerCase();
  return {
    captcha_delivery: lower.includes("captcha-delivery.com"),
    datadome: lower.includes("datadome"),
    body_length: body === null ? null : body.length,
    body_has: Object.fromEntries(REFUSAL_BODY_WORDS.map((word) => [word, lower.includes(word)])) as Record<RefusalBodyWord, boolean>,
  };
}

/** One refused partner request, as names and booleans. Null when the response was already gone. */
async function refusalOf(response: import("playwright-core").Response): Promise<PartnerRefusal | null> {
  try {
    const body = await Promise.race([response.text().catch(() => null), new Promise<null>((done) => setTimeout(() => done(null), REFUSAL_BODY_MS))]);
    const headers = Object.keys(response.headers()).map((name) => name.toLowerCase()).sort();
    return {
      request: pathOf(response.url()),
      status: response.status(),
      headers,
      content_type: headers.includes("content-type"),
      ...refusalBody(body),
    };
  } catch {
    return null;
  }
}

/** At most this many failed requests in the log line: the first ones are the ones that matter. */
const FAILED_REQUESTS_LOGGED = 20;

/** At most this many requests in the requests-by-name line. */
const REQUESTS_LOGGED = 40;
/** WSJ's and Dow Jones's hosts, and the partner's own paths wherever they are served (a fixture's are on 127.0.0.1). */
const WSJ_HOST = /(^|\.)(wsj|dowjones)\.com$/i;

/**
 * One request of the hand-off by name, for the comparison with the owner's own flow (the manager's card (3),
 * 3 November 2026): the wire's header names, the cookie names sent, the names set back. Never a value.
 */
export interface RequestByName {
  method: string;
  /** Host and path, a code segment masked. */
  request: string;
  type: string;
  status: number | null;
  headers: string[];
  cookies: string[];
  set_cookies: string[];
  /** On the partner's API (/p/api/…) only: whether these were sent. */
  api?: { origin: boolean; referer: boolean; x_requested_with: boolean; csrf: boolean };
}

/** The names in a cookie header, or of a set-cookie line: what comes before each `=`. */
export function cookieNames(header: string, separator: ";" | "\n"): string[] {
  const pieces = separator === ";" ? header.split(";") : header.split("\n").map((line) => line.split(";")[0] ?? "");
  return pieces.map((piece) => piece.split("=")[0]!.trim()).filter((name) => name.length > 0);
}

async function byName(request: import("playwright-core").Request, response: import("playwright-core").Response | null): Promise<RequestByName | null> {
  try {
    const sent = await request.allHeaders().catch(() => request.headers());
    const headers = Object.keys(sent).map((name) => name.toLowerCase()).sort();
    const set = response ? (await response.headersArray().catch(() => [])).filter((h) => h.name.toLowerCase() === "set-cookie").map((h) => h.value) : [];
    const pathname = new URL(request.url()).pathname;
    return {
      method: request.method(),
      request: pathOf(request.url()),
      type: request.resourceType(),
      status: response ? response.status() : null,
      headers,
      cookies: cookieNames(sent["cookie"] ?? "", ";"),
      set_cookies: set.flatMap((line) => cookieNames(line, "\n")),
      ...(/^\/p\/api\//.test(pathname)
        ? { api: { origin: "origin" in sent, referer: "referer" in sent, x_requested_with: "x-requested-with" in sent, csrf: headers.some((name) => /^x-(csrf|xsrf)/.test(name)) } }
        : {}),
    };
  } catch {
    return null;
  }
}

async function snapshotOf(page: Page, requestedUrl: string, response: Response | null): Promise<Parameters<RecipeContext["classify"]>[0]> {
  return {
    requested_url: requestedUrl,
    final_url: page.url(),
    title: await page.title().catch(() => ""),
    html: await page.content().catch(() => ""),
    status: response?.status() ?? null,
    headers: response?.headers() ?? {},
  };
}

async function visit(context: RecipeContext, url: string, step: string, referer?: string): Promise<RefreshResult | null> {
  let response: Response | null = null;
  try {
    response = await context.page.goto(url, { waitUntil: "domcontentloaded", timeout: context.stepTimeoutMs, ...(referer ? { referer } : {}) });
  } catch (error) {
    return couldNotOpen(step, url, error);
  }
  return wall(context, step, url, response);
}

/** A challenge on the page stops the run; a sign-in page is for the step to judge. */
async function wall(context: RecipeContext, step: string, url: string, response: Response | null = null): Promise<RefreshResult | null> {
  const seen = context.classify(await snapshotOf(context.page, url, response));
  if (seen && seen.kind !== "login") return blocked(step, seen.kind, seen.reason, context.page.url());
  return null;
}

async function firstVisible(page: Page, selectors: readonly string[]): Promise<Locator | null> {
  for (const selector of selectors) {
    const locator = page.locator(selector).first();
    if ((await locator.count()) > 0 && (await locator.isVisible().catch(() => false))) return locator;
  }
  return null;
}

/** Exactly one visible control whose words match, none of them another way in. */
async function oneControl(page: Page, words: RegExp): Promise<Locator | string> {
  const all = page.locator('button, input[type="submit"], a, [role="button"]');
  const matches: Locator[] = [];
  for (let i = 0; i < (await all.count()); i++) {
    const el = all.nth(i);
    if (!(await el.isVisible().catch(() => false))) continue;
    const text = ((await el.innerText().catch(() => "")) || (await el.getAttribute("value").catch(() => "")) || (await el.getAttribute("aria-label").catch(() => "")) || "").replace(/\s+/g, " ").trim();
    if (words.test(text)) matches.push(el);
  }
  if (matches.length !== 1) return `found ${matches.length} controls reading ${words}, not one`;
  const control = matches[0]!;
  const said = `${await control.getAttribute("aria-label").catch(() => "")} ${await control.innerText().catch(() => "")}`;
  const other = NEVER_PRESS.exec(said);
  if (other) return `the control reads "${said.trim()}", which mentions ${other[0]}, and that one is never pressed`;
  return control;
}

/** A visible box a person types into, with whatever names it: its label, its name, what it autocompletes. */
interface TypingBox {
  type: string;
  said: string;
}

async function typingBoxes(page: Page): Promise<TypingBox[]> {
  return page
    .locator("input, textarea")
    .evaluateAll((elements) =>
      elements.flatMap((el) => {
        const input = el as HTMLInputElement;
        const type = (input.getAttribute("type") || "text").toLowerCase();
        if (!["text", "email", "password", "tel", "search"].includes(type) && el.tagName !== "TEXTAREA") return [];
        const box = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        if (box.width === 0 || box.height === 0 || style.visibility === "hidden" || style.display === "none") return [];
        const said = [
          input.labels?.[0]?.innerText,
          el.getAttribute("aria-label"),
          el.getAttribute("placeholder"),
          el.getAttribute("name"),
          el.getAttribute("autocomplete"),
          el.closest("label")?.textContent,
          el.previousElementSibling?.textContent,
        ]
          .map((part) => (part ?? "").replace(/\s+/g, " ").trim())
          .filter((part, i, all) => part && all.indexOf(part) === i)
          .join(" ")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 120);
        return [{ type, said }];
      }),
    )
    .catch(() => []);
}

/** A box for a person's name, never a user name. */
const NAME_BOX = /first|last|given|family|surname|full\s*name/i;

/**
 * Does this page make an account? By its boxes, not its words (manager's
 * ruling, 6 October 2026, from the owner's screenshot of 5 October): the
 * signed-in register page is headed "Create Account" too, and has no box to
 * type in at all. A page makes accounts when it has boxes for a person's name,
 * or an email box and a password box under create-account words. Dow Jones's
 * own sign-in page, an email and a password and no such words, does not.
 */
async function createsAccount(page: Page): Promise<string | null> {
  if ((await page.locator(CREATE_ONLY).count().catch(() => 0)) > 0) return "a first-name or confirm-password field";
  const typing = await typingBoxes(page);
  const named = typing.filter((box) => box.type === "text" && NAME_BOX.test(box.said) && !/user/i.test(box.said));
  if (named.length > 0) return `boxes for a name (${named.map((box) => `"${box.said.slice(0, 30)}"`).join(", ")})`;
  const text = await bodyText(page);
  // The live form's boxes are named only by the words beside them.
  if (/first name/i.test(text) && /last name/i.test(text) && typing.some((box) => box.type === "text")) return 'boxes beside "First Name" and "Last Name"';
  const email = typing.some((box) => box.type === "email" || /e-?mail|user/i.test(box.said));
  const password = typing.some((box) => box.type === "password");
  if (email && password && /create (an |your )?account|this will be your login id|sign\s*up|register now/i.test(text)) {
    return "an email box and a password box under create-account words";
  }
  return null;
}

/** The signed-in register page's own line: "Not <email>? Click Here to logout". */
const LOGOUT_LINE = /\bnot\b[^?\n]{1,120}\?\s*click\s+here\s+to\s+log\s*-?\s*out/i;

/**
 * Is this the signed-in register page, the one page REGISTER may ever be
 * pressed on? As the owner's screenshot of 5 October 2026 shows it: no box
 * to type in, a REGISTER, and the "Not …? Click Here to logout" line (its
 * "Create Account" heading notwithstanding). The two boxes are the register
 * step's own check. Null when it is; otherwise what it lacks.
 */
async function notSignedInPage(page: Page): Promise<string | null> {
  const typing = await typingBoxes(page);
  if (typing.length > 0) return `it has ${typing.length} ${typing.length === 1 ? "box" : "boxes"} to type in`;
  if (!LOGOUT_LINE.test(await bodyText(page))) return 'it has no "Not …? Click Here to logout" line';
  if ((await page.getByRole("button", { name: /^register$/i }).count()) === 0) return "it has no REGISTER";
  return null;
}

/** The register page as drawn: its REGISTER, or a way in, visible; or the step's time, whichever first. */
async function renderedRegisterPage(page: Page, timeoutMs: number): Promise<void> {
  const drawn = page
    .getByRole("button", { name: /^register$/i })
    .or(page.getByRole("button", { name: EXISTING_USER }))
    .or(page.getByRole("link", { name: EXISTING_USER }))
    .first();
  await drawn.waitFor({ state: "visible", timeout: timeoutMs }).catch(() => {});
  // A moment more for the rest of the same render: the SIGN IN beside a REGISTER drawn first.
  await page.waitForTimeout(500);
}

/**
 * Does the page offer the existing user's way in? Measured on the first live
 * run (5 October 2026, 19:53 EDT): the register page shows its two boxes and
 * REGISTER *and* a SIGN IN button while signed out, so the boxes alone say
 * nothing about who is signed in.
 */
async function offersSignIn(page: Page): Promise<boolean> {
  const all = page.locator('button, a, [role="button"]');
  for (let i = 0; i < (await all.count()); i++) {
    const el = all.nth(i);
    if (!(await el.isVisible().catch(() => false))) continue;
    if (EXISTING_USER.test(((await el.innerText().catch(() => "")) || "").replace(/\s+/g, " ").trim())) return true;
  }
  return false;
}

/**
 * How long a SIGN IN gets to appear before the page is taken as signed in. The
 * third live pass (6 October 2026, 04:05 EDT, on 62ab668) showed the register
 * page drawing REGISTER and its boxes first and SIGN IN after them, a separate
 * render: half a second after REGISTER was not enough. Signed in, this is the
 * whole cost; signed out, the button usually comes at once.
 */
export const SIGN_IN_APPEARS_MS = 6_000;

/** Is a way in for an existing user offered, within SIGN_IN_APPEARS_MS? */
async function signInAppears(page: Page, withinMs = SIGN_IN_APPEARS_MS): Promise<boolean> {
  const deadline = Date.now() + withinMs;
  for (;;) {
    if (await offersSignIn(page)) return true;
    if (Date.now() >= deadline) return false;
    await page.waitForTimeout(250);
  }
}

/** A page's host and path, for the log: never its query, which may carry a token. */
function pathOf(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.host + parsed.pathname.split("/").map((segment) => (CODE_SEGMENT.test(segment) ? "<code>" : segment)).join("/");
  } catch {
    return "";
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

/**
 * The main frame's navigations from now until stop(), each as host and path:
 * every hop of a redirect chain, which a goto reports only the end of.
 */
function navigationsOf(page: Page): { stop: () => string[] } {
  const seen: string[] = [];
  const onRequest = (request: import("playwright-core").Request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) seen.push(pathOf(request.url()));
  };
  page.on("request", onRequest);
  return {
    stop() {
      page.off("request", onRequest);
      return [...seen];
    },
  };
}

/**
 * What a page shows, for a stop that would otherwise say nothing (manager's
 * ruling, 8 October 2026): its headings, the types of its visible inputs, the
 * host of each frame (never a path or query), and its visible text, short.
 * Emails and runs of six or more digits are masked, and so is every secret
 * the run holds, wherever it appears; nothing typed is ever read back.
 */
export async function pageShows(page: Page, secrets: readonly string[] = []): Promise<string> {
  const seen = await page
    .evaluate(() => {
      const visible = (el: Element) => {
        const box = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return box.width > 0 && box.height > 0 && style.visibility !== "hidden" && style.display !== "none";
      };
      const words = (el: Element) => ((el as HTMLElement).innerText || el.textContent || "").replace(/\s+/g, " ").trim();
      return {
        headings: [...document.querySelectorAll("h1, h2, h3, [role=heading]")].filter(visible).map(words).filter(Boolean).slice(0, 5),
        inputs: [...document.querySelectorAll("input, textarea, select")].filter(visible).map((el) => (el.tagName === "INPUT" ? (el.getAttribute("type") || "text").toLowerCase() : el.tagName.toLowerCase())),
        frames: [...document.querySelectorAll("iframe")].map((el) => {
          try {
            return new URL(el.getAttribute("src") || "", location.href).host || "(no address)";
          } catch {
            return "(no address)";
          }
        }),
        text: (document.body?.innerText || "").replace(/\s+/g, " ").trim(),
      };
    })
    .catch(() => null);
  if (!seen) return "nothing that could be read";
  const mask = (text: string) => {
    let out = text;
    for (const secret of secrets) if (secret && secret.length >= 4) out = out.split(secret).join("<secret>");
    return out
      .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "<email>")
      .replace(/\d{6,}/g, "<number>")
      // The account holder's name, as a page greets them (10 October 2026: "Welcome Back, <name>", "Not <name>?").
      .replace(/\b([Ww]elcome(?: [Bb]ack)?|[Hh]ello|[Hh]i|[Hh]ey),\s*\p{Lu}[\p{L}'’-]*/gu, "$1, <name>")
      .replace(/\bnot\s+[^?\n<]{1,40}\?/gi, "Not <name>?");
  };
  const list = (items: string[]) => (items.length ? items.map((item) => `"${mask(item).slice(0, 60)}"`).join(", ") : "none");
  const frames = [...new Set(seen.frames)];
  const text = mask(seen.text);
  return [
    `headings ${list(seen.headings)}`,
    `inputs ${seen.inputs.length ? seen.inputs.join(", ") : "none"}`,
    `frames from ${frames.length ? frames.join(", ") : "nowhere"}`,
    `text "${text.slice(0, 300)}${text.length > 300 ? "…" : ""}"`,
  ].join("; ");
}

/** Loaded, and the address unchanged for a second and a half, or the time is up. */
async function settled(page: Page, withinMs: number): Promise<void> {
  const deadline = Date.now() + withinMs;
  await page.waitForLoadState("load", { timeout: withinMs }).catch(() => {});
  let url = page.url();
  let since = Date.now();
  while (Date.now() < deadline && Date.now() - since < 1_500) {
    await page.waitForTimeout(250);
    if (page.url() !== url) {
      url = page.url();
      since = Date.now();
    }
  }
}

async function bodyText(page: Page): Promise<string> {
  return page.locator("body").innerText().catch(() => "");
}

/**
 * Set a box on or off and say whether it took (null) or why not. A visible box
 * is checked as Playwright checks one. The live page's boxes are hidden inputs
 * behind a styled control (16 October 2026: `input#multiplePrivacyPolicy-0`,
 * not visible, so `check()` waited out its 30 s): such a box gets a click
 * dispatched on the input itself, which toggles it without aiming at anything
 * on screen — the terms label holds a "Terms of Use" link a click on the label
 * could follow — and only if that did not take, a click on its `label[for]`
 * when the label holds no link or button. Either way the box's own state is
 * read back after.
 */
async function setBox(page: Page, box: Locator, want: boolean, timeoutMs: number): Promise<string | null> {
  const state = () => box.isChecked().catch(() => !want);
  const took = async () => {
    for (let i = 0; i < 10; i++) {
      if ((await state()) === want) return true;
      await page.waitForTimeout(100);
    }
    return false;
  };
  if ((await state()) === want) return null;
  if (await box.isVisible().catch(() => false)) {
    await (want ? box.check({ timeout: timeoutMs }) : box.uncheck({ timeout: timeoutMs })).catch(() => {});
    return (await took()) ? null : "it did not change when pressed";
  }
  await box.dispatchEvent("click").catch(() => {});
  if (await took()) return null;
  const id = await box.getAttribute("id").catch(() => null);
  if (id) {
    const label = page.locator(`label[for="${id.replace(/["\\]/g, "\\$&")}"]`).first();
    const plain = (await label.count()) === 1 && (await label.isVisible().catch(() => false)) && (await label.locator("a, button").count()) === 0;
    if (plain) {
      await label.click({ timeout: timeoutMs }).catch(() => {});
      if (await took()) return null;
    }
  }
  return "it is hidden, and neither a click on it nor on a plain label for it changed it";
}

/** The register page's boxes, each with the words beside it. */
async function boxes(page: Page): Promise<{ box: Locator; words: string; checked: boolean }[]> {
  const all = page.locator('input[type="checkbox"]');
  const out: { box: Locator; words: string; checked: boolean }[] = [];
  for (let i = 0; i < (await all.count()); i++) {
    const box = all.nth(i);
    const words = await box
      .evaluate((el) => {
        const input = el as HTMLInputElement;
        const label = input.labels?.[0]?.innerText || el.getAttribute("aria-label") || el.closest("label")?.textContent || el.parentElement?.textContent || "";
        return label.replace(/\s+/g, " ").trim();
      })
      .catch(() => "");
    out.push({ box, words, checked: await box.isChecked().catch(() => false) });
  }
  return out;
}

/**
 * Watch the partner page from the library's hand-off on, then wait for it to settle: a step's time, or
 * IN_BETWEEN_STEPS steps' from the hand-off once it has shown fetch-user. Logged whatever it does: where it ended,
 * when it last moved, how long it was waited on, and the requests that failed meanwhile, every one by host and path
 * only (a code segment masked). Started before the hand-off's first load, so fetch-user's own requests are seen.
 */
function watchThePartnerPage(page: Page): { settle: (context: RecipeContext, step: string, wait: boolean) => Promise<PartnerRefusal[]> } {
  const started = Date.now();
  let movedAt: number | null = null;
  const failed = new Set<string>();
  const onNavigated = (frame: import("playwright-core").Frame) => {
    if (frame === page.mainFrame()) movedAt = Date.now();
  };
  const named: Promise<RequestByName | null>[] = [];
  let seen = 0;
  const nameIt = (request: import("playwright-core").Request, response: import("playwright-core").Response | null) => {
    let url: URL;
    try {
      url = new URL(request.url());
    } catch {
      return;
    }
    if (!WSJ_HOST.test(url.hostname) && !PARTNER_API_PATH.test(url.pathname)) return;
    if (seen++ < REQUESTS_LOGGED) named.push(byName(request, response));
  };
  const onFailed = (request: import("playwright-core").Request) => {
    failed.add(`${request.resourceType()} ${pathOf(request.url())} (${request.failure()?.errorText ?? "failed"})`);
    nameIt(request, null);
  };
  /**
   * What answered no on the partner page's own paths (/p/…), for the bot-wall question (the manager's ruling,
   * 30 October 2026): its header names and whether its body names DataDome or its captcha host. Names and booleans
   * only — never a header's value, never the body.
   */
  const refusals: Promise<PartnerRefusal | null>[] = [];
  const onResponse = (response: import("playwright-core").Response) => {
    nameIt(response.request(), response);
    if (response.status() < 400) return;
    failed.add(`${response.request().resourceType()} ${pathOf(response.url())} (HTTP ${response.status()})`);
    if (PARTNER_API_PATH.test(new URL(response.url()).pathname)) refusals.push(refusalOf(response));
  };
  page.on("framenavigated", onNavigated);
  page.on("requestfailed", onFailed);
  page.on("response", onResponse);
  const pathname = () => {
    try {
      return new URL(page.url()).pathname;
    } catch {
      return "";
    }
  };
  const stop = () => {
    page.off("framenavigated", onNavigated);
    page.off("requestfailed", onFailed);
    page.off("response", onResponse);
  };
  return {
    async settle(context, step, wait) {
      let inBetween = false;
      let deadline = wait ? Date.now() + context.stepTimeoutMs : 0;
      try {
        for (;;) {
          if (page.isClosed() || SETTLED_PATHS.some((path) => path.test(pathname()))) break;
          if (!inBetween && FETCH_USER_PATH.test(pathname())) {
            inBetween = true;
            deadline = Math.max(deadline, started + IN_BETWEEN_STEPS * context.stepTimeoutMs);
          }
          if (Date.now() >= deadline) break;
          await page.waitForTimeout(250);
        }
      } finally {
        stop();
      }
      const walls = (await Promise.all(refusals)).filter((refusal): refusal is PartnerRefusal => refusal !== null).slice(0, FAILED_REQUESTS_LOGGED);
      const at: number | null = movedAt;
      context.logger.info(
        {
          step,
          final: pathOf(page.isClosed() ? "" : page.url()),
          settled: SETTLED_PATHS.some((path) => path.test(pathname())),
          through_fetch_user: inBetween,
          last_moved_ms: at === null ? null : at - started,
          waited_ms: Date.now() - started,
          failed: [...failed].slice(0, FAILED_REQUESTS_LOGGED),
          failed_count: failed.size,
          refusals: walls,
        },
        "the partner page after the library's hand-off",
      );
      context.logger.info(
        { step, requests: (await Promise.all(named)).filter((one): one is RequestByName => one !== null), requests_seen: seen },
        "the partner page's requests, by name",
      );
      return walls;
    },
  };
}

/**
 * The library's hand-off: its WSJ page, then the one link on it, through the
 * catalog's e-resource redirect to partner.wsj.com/p/<id>/register. Every hop
 * is logged by host and path, never a query. Taken once on the way in, and
 * once more after the sign-in, so the register page is always one the library
 * opened.
 */
async function throughTheLibrary(context: RecipeContext, validationUrl: string, step: string): Promise<RefreshResult | null> {
  const { page } = context;
  const problem = await visit(context, validationUrl, step);
  if (problem) return problem;
  const link = page.getByRole("link", { name: VALIDATION_LINK });
  if ((await link.count()) !== 1) return stepFailed(step, `found ${await link.count()} links reading "Create your account or log in as an existing user.", not one`, page.url());
  const href = await link.getAttribute("href");
  let destination: string;
  try {
    destination = new URL(href ?? "", page.url()).toString();
  } catch {
    return stepFailed(step, "the library's WSJ link has no address", page.url());
  }
  // Following the href is what the click does, without depending on how a new tab is reported.
  const hops = navigationsOf(page);
  const partner = watchThePartnerPage(page);
  const handed = await visit(context, destination, step, page.url());
  // Logged either way, so its listeners come off and a stop on the way is measured too; waited on only after a hand-off.
  const walls = await partner.settle(context, step, handed === null);
  if (handed) {
    hops.stop();
    return handed;
  }
  context.logger.info({ step, hops: hops.stop() }, "the library's link, hop by hop");
  /** Stopped on /error or fetch-user with PerimeterX's page in the refusals: the bot defence, said by name, before the site's failure. */
  const walled = walls.filter(byBotDefence);
  if (walled.length > 0 && (PARTNER_ERROR_PATH.test(new URL(page.url()).pathname) || FETCH_USER_PATH.test(new URL(page.url()).pathname))) {
    return {
      ok: false,
      reason: "step_failed",
      step,
      detail: `${BOT_DEFENCE} (${walled.map((refusal) => refusal.request).join(", ")}; ended on ${pathOf(page.url())}); nothing pressed`,
      url: redactUrl(page.url()),
      quiet: true,
      notifyOnce: BOT_DEFENCE_NOTICE,
    };
  }
  if (PARTNER_ERROR_PATH.test(new URL(page.url()).pathname)) {
    return { ok: false, reason: "step_failed", step, detail: `${PARTNER_PAGE_NOT_FOUND} (${pathOf(page.url())}); nothing pressed`, url: redactUrl(page.url()), quiet: true };
  }
  /**
   * Still on fetch-user after its three steps' time: the same failure on WSJ's side (31 Oct 04:02Z and 2 Nov 10:14Z
   * stood in the box as "unknown" while /error, the other end of it, was quiet; no bot-wall mark in any reading).
   */
  if (FETCH_USER_PATH.test(new URL(page.url()).pathname)) {
    return { ok: false, reason: "step_failed", step, detail: `${PARTNER_STUCK} (${pathOf(page.url())}); nothing pressed`, url: redactUrl(page.url()), quiet: true };
  }
  if (await hasPasswordField(page)) {
    if (!REGISTER_PATH.test(new URL(page.url()).pathname) && (await firstVisible(page, CARD_FIELDS))) {
      return loginRequired(step, "the catalog asked for its login again on the way to WSJ; not trying again", page.url());
    }
  }
  if (!REGISTER_PATH.test(new URL(page.url()).pathname)) {
    /**
     * The pass already running (10 October 2026, 09:14Z, the owner's own
     * redemption the evening before): signed in, the hand-off ends on
     * /p/<id>/welcome-back, "Welcome Back, <name> · Looks like you already
     * have a subscription... · OK, LET'S GO", with no box to type in. A
     * success with nothing pressed; the page gives no end, so the next look
     * is in WELCOME_BACK_RECHECK_MS rather than fallback_every (manager's
     * ruling, 9 October: from hour N of a 72 h pass, 60 h overshoots it).
     */
    if (WELCOME_BACK_PATH.test(new URL(page.url()).pathname) && ALREADY_ACTIVE.test(await bodyText(page)) && (await typingBoxes(page)).length === 0) {
      context.logger.info({ step, page: pathOf(page.url()) }, "the pass is still active: the library's link says the account already has a subscription; nothing pressed");
      return {
        ok: true,
        recheck_in_ms: WELCOME_BACK_RECHECK_MS,
        detail: `pass still active: the library's link led to ${pathOf(page.url())}, which says the account already has a subscription; nothing pressed; looking again in ${WELCOME_BACK_RECHECK_MS / 3_600_000} h`,
      };
    }
    // 10 October 2026: signed in, the link led to /welcome-back, and nothing said what that page said. Say it.
    const shows = await pageShows(page, Object.values(context.secrets));
    return stepFailed(step, `the library's link led to ${pathOf(page.url())}, not a WSJ register page; nothing pressed. The page shows: ${shows}`, page.url());
  }
  return null;
}

/**
 * Sign in as the existing WSJ user, at most once: the existing-user control on
 * the register page, then an email, Continue, and a password. Whatever comes
 * back is the answer; there is no second try.
 */
async function signInToWsj(context: RecipeContext, page: Page): Promise<RefreshResult | null> {
  const { secrets } = context;
  const email = secrets["wsj_email"] ?? "";
  const password = secrets["wsj_password"] ?? "";

  // Signed in already: nothing offers SIGN IN within the wait, and nothing asks who you are.
  if (!(await signInAppears(page)) && !(await firstVisible(page, EMAIL_FIELDS)) && (await passwordFields(page)) === 0) {
    return null;
  }
  /**
   * Never type into a form that makes an account (6 October 2026). The live
   * register page is one — "Create Account · Already have an account? SIGN
   * IN · First Name · Last Name · Email (username) · Password" — with fields
   * that carry no names, and three passes typed the WSJ email and password into
   * its boxes and pressed its SIGN IN. On such a page the only thing done is
   * the existing user's SIGN IN, with nothing typed; the credentials go only
   * into a page that asks for them and does not make an account.
   */
  const makes = await createsAccount(page);
  if (makes) {
    context.logger.info({ step: "wsj-sign-in", page: pathOf(page.url()), why: makes }, "the page makes accounts: pressing its existing user's SIGN IN, with nothing typed");
    const existing = await oneControl(page, EXISTING_USER);
    if (typeof existing === "string") return loginRequired("wsj-sign-in", `${pathOf(page.url())} makes accounts (${makes}) and offers no single way in for an existing user: ${existing}; nothing was typed.`, page.url());
    await existing.click({ timeout: context.stepTimeoutMs });
    await page.waitForLoadState("domcontentloaded", { timeout: context.stepTimeoutMs }).catch(() => {});
    await page.waitForTimeout(1_000);
    const still = await createsAccount(page);
    if (still) {
      return loginRequired(
        "wsj-sign-in",
        `SIGN IN on the page that makes accounts did not lead to a sign-in form: ${pathOf(page.url())} still shows ${still}; nothing was typed. Sign in once through the live view.`,
        page.url(),
      );
    }
  } else if (!(await firstVisible(page, EMAIL_FIELDS))) {
    const existing = await oneControl(page, EXISTING_USER);
    if (typeof existing === "string") return (await checkInsteadOfField(page, "wsj-sign-in", "WSJ")) ?? loginRequired("wsj-sign-in", `the register page offered no single way in for an existing user: ${existing}.`, page.url());
    await existing.click({ timeout: context.stepTimeoutMs });
    await page.waitForLoadState("domcontentloaded", { timeout: context.stepTimeoutMs }).catch(() => {});
  }
  const problem = await wall(context, "wsj-sign-in", page.url());
  if (problem) return problem;
  if ((await page.locator(CREATE_ONLY).count()) > 0 && (await passwordFields(page)) !== 1) {
    return loginRequired("wsj-sign-in", "WSJ showed a form that makes a new account; this run never makes one.", page.url());
  }

  // The login page is an app that draws its box after the document has loaded (3 November 2026, from www.wsj.com's
  // Sign In): given a step's time to appear before it is judged absent.
  await page.locator(EMAIL_FIELDS.join(", ")).first().waitFor({ state: "visible", timeout: context.stepTimeoutMs }).catch(() => {});
  const emailField = await firstVisible(page, EMAIL_FIELDS);
  if (!emailField) return (await checkInsteadOfField(page, "wsj-sign-in", "WSJ")) ?? loginRequired("wsj-sign-in", "the WSJ sign-in has no email box this run could fill.", page.url());
  // Once more, just before typing: whatever page this is, it does not make accounts.
  const emailPage = await createsAccount(page);
  if (emailPage) return loginRequired("wsj-sign-in", `${pathOf(page.url())} asks for the email and also makes accounts (${emailPage}); nothing was typed.`, page.url());
  context.logger.info({ step: "wsj-sign-in", page: pathOf(page.url()), why: "no create-account words or fields" }, "a sign-in page that makes no accounts: typing the email");
  const badEmail = await fillChecked(emailField, email, "email", STAKES);
  if (badEmail) return stepFailed("wsj-sign-in", badEmail, page.url());

  const passwordField = page.locator(PASSWORD_FIELD).first();
  if (!(await passwordField.isVisible().catch(() => false))) {
    const next = await oneControl(page, CONTINUE);
    if (typeof next === "string") return loginRequired("wsj-sign-in", `not continuing: ${next}.`, page.url());
    await next.click({ timeout: context.stepTimeoutMs });
    await Promise.race([
      passwordField.waitFor({ state: "visible", timeout: Math.min(context.stepTimeoutMs, 10_000) }),
      page.locator(CODE_STEP).first().waitFor({ state: "visible", timeout: Math.min(context.stepTimeoutMs, 10_000) }),
    ]).catch(() => {});
  }
  if (await page.locator(CODE_STEP).first().isVisible().catch(() => false)) {
    return loginRequired("wsj-sign-in", "WSJ asked for a code; nothing here reads one.", page.url());
  }
  const blockedNow = await wall(context, "wsj-sign-in", page.url());
  if (blockedNow) return blockedNow;
  if (!(await passwordField.isVisible().catch(() => false))) {
    return loginRequired("wsj-sign-in", "no password box came after Continue; WSJ wants something this run does not recognise.", page.url());
  }

  // And before the password: still a page that makes no accounts (a two-step sign-in shows it only now).
  const passwordPage = await createsAccount(page);
  if (passwordPage) return loginRequired("wsj-sign-in", `${pathOf(page.url())} asks for the password and also makes accounts (${passwordPage}); the password was not typed.`, page.url());
  context.logger.info({ step: "wsj-sign-in", page: pathOf(page.url()), why: "no create-account words or fields" }, "a sign-in page that makes no accounts: typing the password");
  const submit = await oneControl(page, SIGN_IN);
  if (typeof submit === "string") return loginRequired("wsj-sign-in", `not submitting: ${submit}.`, page.url());
  const badPassword = await fillChecked(passwordField, password, "password", STAKES);
  if (badPassword) return stepFailed("wsj-sign-in", badPassword, page.url());
  const disturbed = await settleBeforeSubmit(context, page, submit, [[passwordField, password, "password"]], STAKES);
  if (disturbed) return stepFailed("wsj-sign-in", disturbed, page.url());

  /**
   * One attempt, and it has worked only once the page has left the sign-in's
   * host and settled (manager's ruling, 6 October 2026). The 20:09Z pass took
   * "the password box is gone" for success, which is also true for the moment
   * the sign-in page unloads, and could not say where the sign-in sent it.
   */
  const signInHost = hostOf(page.url());
  const hops = navigationsOf(page);
  await submit.click({ timeout: context.stepTimeoutMs });
  let deadline = Date.now() + Math.min(context.stepTimeoutMs, SETTLE_MS);
  let left = false;
  let continued = false;
  while (Date.now() < deadline) {
    if (await page.locator(CODE_STEP).first().isVisible().catch(() => false)) {
      hops.stop();
      return loginRequired("wsj-sign-in", "WSJ asked for a code after the password; nothing here reads one.", page.url());
    }
    // Left first: where it lands may have password boxes of its own (the partner's create form does).
    if (hostOf(page.url()) !== signInHost) {
      left = true;
      break;
    }
    /**
     * Dow Jones's "Verify your Email Address" page, after an accepted password
     * (9 October 2026: six stops, then the owner's own sign-in pressed
     * "Continue to WSJ" on it). Its one way on is pressed, once, and nothing
     * else: never "Send Verification Email", nothing typed (manager's ruling).
     */
    if (!continued && (await passwordFields(page)) === 0 && VERIFY_EMAIL.test(await bodyText(page))) {
      const onward = await oneControl(page, CONTINUE_TO_WSJ);
      if (typeof onward === "string") {
        hops.stop();
        return loginRequired("wsj-sign-in", `Dow Jones asks to verify the email address and offers no single way on: ${onward}; nothing pressed.`, page.url());
      }
      context.logger.info({ step: "wsj-sign-in", page: pathOf(page.url()) }, "Dow Jones asks to verify the email address: pressing its one \"Continue to WSJ\", nothing else");
      continued = true;
      await onward.click({ timeout: context.stepTimeoutMs });
      // Its own time to leave the sign-in's host.
      deadline = Date.now() + Math.min(context.stepTimeoutMs, SETTLE_MS);
      continue;
    }
    if ((await passwordFields(page)) > 0) {
      const said = WSJ_ERRORS.exec(await bodyText(page));
      if (said) {
        hops.stop();
        return loginRequired("wsj-sign-in", `WSJ did not accept that email and password ("${said[0]}"); not trying again.`, page.url());
      }
    }
    await page.waitForTimeout(300);
  }
  if (!left) {
    hops.stop();
    const still = (await passwordFields(page)) > 0 ? "was still asking for a password" : `took the password and stayed on ${pathOf(page.url())}`;
    // Five passes stopped here on 7–8 October with nothing to say what the page showed: say it.
    const shows = await pageShows(page, Object.values(context.secrets));
    return loginRequired("wsj-sign-in", `the Dow Jones sign-in ${still} after one attempt, without saying why; not trying again. The page shows: ${shows}`, page.url());
  }
  await settled(page, Math.max(2_000, deadline - Date.now()));
  context.logger.info({ step: "wsj-sign-in", page: pathOf(page.url()), hops: hops.stop() }, "signed in to Dow Jones: left the sign-in page and landed");
  return wall(context, "wsj-sign-in", page.url());
}

/* ---------- the split hand-off (the manager's rulings, 3 November 2026, plan e04f05a) ---------- */

/**
 * The catalog step stays here, in bcpl's Chrome, on its 6 h cadence. The partner leg goes to the owner's own Chrome,
 * which PerimeterX lets through, through the browse runner: the recipe holds the catalog's hand-off at its last hop,
 * takes the partner address (with the library's single-use code in it) without following it, and hands that address to
 * one browse call. The code travels inside the daemon only, and is `<code>` in everything written.
 *
 * Only when the pass needs it: the recipe's own entitlement check (one WSJ article read on bcpl, counted) failed, or
 * 72 h have passed since the last redemption that passed. Otherwise the run ends after the check, and a tab in the
 * owner's Chrome opens about every three days, not four times a day.
 */
export const PASS_MS = 72 * 3_600_000;
export const CHECK_EVERY_MS = 6 * 3_600_000;
/**
 * An article read is the pass working when both are above these, set from every via.reader read of www.wsj.com on bcpl
 * in the events table (3 November 2026): with the pass, 4,331 to 14,848 characters and 21 to 66 paragraphs (14 reads,
 * 10-14 October); without it, teasers of 613 to 1,144 characters and 4 to 7 paragraphs (7 reads). The first live check
 * read 2,137 and 15 on a page of 2,150 and called it renewed, under a line of 2,000 and 7 taken from one teaser.
 *
 * The paragraph line was "more than 20", one under the fewest full read's 21, and on 11 November at 14:50Z a short
 * earnings story read 5,002 characters in exactly 20 paragraphs, the same before and after a fresh WSJ sign-in: a full
 * read called a teaser, and a false hold (card w1, plan 10aedc0). The characters alone part every teaser (1,144 at
 * most) from every full read (4,331 at least); the paragraphs now only need to be past every teaser's 7, at more than 10.
 */
export const RENEWED_CHARACTERS = 4_000;
export const RENEWED_PARAGRAPHS = 10;
/** A page with less visible text than every recorded WSJ page (4,064 and up) has not rendered enough to judge. */
export const JUDGEABLE_PAGE_CHARACTERS = 4_000;
/** The browse call's time limit, inside the recipe's own (runTimeoutMs below). */
const HAND_OFF_TIMEOUT_MS = 300_000;
/** The partner address the catalog hands off to: a path, so a fixture on 127.0.0.1 is held the same way. */
const PARTNER_TARGET = /\/p\/[A-Za-z0-9_-]+\/enter-redemption-code\/[A-Za-z0-9_-]+/;
const PARTNER_TARGETS_IN = /(?:https?:\/\/[^\s"'<>]+?)?\/p\/[A-Za-z0-9_-]+\/enter-redemption-code\/[A-Za-z0-9_-]+/g;
/** What the held hop answers instead: nothing to run, nothing to follow. */
const HELD_PAGE = "<!doctype html><title>held</title><p>The library's hand-off, held by onebrowser.</p>";

export const HAND_OFF_FAILED = "renewing the pass through the owner's Chrome did not take";
export const GRANTED_ELSEWHERE = "the pass was redeemed in the owner's Chrome but bcpl's own WSJ sign-in does not carry it";
export const grantedElsewhereNotice = {
  title: "onebrowser: WSJ through the library needs a hand",
  body: "The library's WSJ pass was redeemed in your own Chrome, but bcpl still reads WSJ's teaser after signing in to WSJ afresh. Renewal is held until you say what to do.",
  during: GRANTED_ELSEWHERE,
};
/** WSJ's own sign-out, as bcpl's signed-in www.wsj.com links it (captured 3 November 2026: "Sign Out", /client/logout). */
export const WSJ_LOGOUT_PATH = "/client/logout";
const WSJ_ORIGIN = "https://www.wsj.com";
/** `refresh.params.wsj_resign_in_at`, set by the manager: an ISO time later than the last run makes the run sign in afresh once. */
export const RESIGN_IN_PARAM = "wsj_resign_in_at";
/** What a browse answer says when the pass was granted or already running (3 November 2026: "Redemption Successful"). */
const SUCCESS_SAID = /redemption successful|already have a subscription|welcome back/i;
export const handOffNotice = (why: string) => ({
  title: "onebrowser: WSJ through the library needs a hand",
  body: `Renewing the library's WSJ pass through your own Chrome did not take: ${why}.`,
  during: HAND_OFF_FAILED,
});

export interface EntitlementReading {
  characters: number;
  paragraphs: number;
  /** The page's own visible text, for whether it rendered enough to judge. */
  page: number;
}

export const renewedBy = (reading: EntitlementReading): boolean => reading.characters > RENEWED_CHARACTERS && reading.paragraphs > RENEWED_PARAGRAPHS;

/** One article of the day's front-page read, on bcpl, as the reader view extracts it: counts only, never text. */
async function entitlementCheck(context: RecipeContext, step: string): Promise<EntitlementReading | RefreshResult> {
  // Card LS2: this node's own read first; with none (a node that has not made the front page), the address the last holder's document carried.
  const article = articleToCheck(context.frontPageLinks?.(ENTITLEMENT_SOURCE) ?? [], context.carriedArticle?.() ?? null);
  if (!article) {
    return { ok: false, reason: "step_failed", step, detail: `no article in the ${ENTITLEMENT_SOURCE} front page's latest read, and none carried from the last holder, to check the pass with; nothing sent to WSJ`, quiet: true, ...(wsjReached.has(context) ? {} : { notReached: true as const }) };
  }
  const problem = await visit(context, article, step);
  if (problem) return problem;
  // As via waits before its reader view, so the counts compare with via.reader's.
  await settleOnContent(context.page);
  const extraction = (await context.page.evaluate(readerExpression()).catch(() => null)) as ReaderExtraction | null;
  const reading = {
    characters: extraction?.article?.textLength ?? 0,
    paragraphs: extraction?.article ? (extraction.article.content.match(/<p[\s>]/gi) ?? []).length : 0,
    page: extraction?.pageTextLength ?? 0,
  };
  context.logger.info({ step, article: pathOf(article), characters: reading.characters, paragraphs: reading.paragraphs, page_characters: reading.page, renewed: renewedBy(reading) }, "the entitlement check");
  if (reading.page < JUDGEABLE_PAGE_CHARACTERS) {
    return {
      ok: false,
      reason: "step_failed",
      step,
      detail: `the article did not render enough to judge the pass (${reading.page} characters on the page, under ${JUDGEABLE_PAGE_CHARACTERS}); nothing sent to WSJ`,
      quiet: true,
    };
  }
  return reading;
}

const counted = (reading: EntitlementReading) => `an article read ${reading.characters} characters, ${reading.paragraphs} paragraph(s) of ${reading.page}`;

/** What the held hop was, for the 302-or-page question: names and booleans, never the address. */
interface HeldShape {
  hop: string;
  status: number;
  location: boolean;
  content_type: string | null;
  href: boolean;
  meta: boolean;
  script: boolean;
  /** In the body but in none of the three (a form's action, a value, a JSON field): the 3 November live page's form. */
  body_text: boolean;
}

/**
 * The library's link, followed in bcpl's Chrome with CDP Fetch holding it: each catalog `esource…` answer is looked at
 * before the page gets it; the one naming the partner address (a 302's location, or a page's link, meta refresh or
 * script) is answered with a blank page instead, so nothing follows it. Anything to partner.wsj.com, or to a
 * redemption path anywhere, is refused before it leaves, so the code is never spent against the wall.
 */
async function captureHandOff(context: RecipeContext, validationUrl: string, step: string): Promise<{ url: string } | RefreshResult> {
  const { page } = context;
  const problem = await visit(context, validationUrl, step);
  if (problem) return problem;
  const link = page.getByRole("link", { name: VALIDATION_LINK });
  if ((await link.count()) !== 1) return stepFailed(step, `found ${await link.count()} links reading "Create your account or log in as an existing user.", not one`, page.url());
  let destination: string;
  try {
    destination = new URL((await link.getAttribute("href")) ?? "", page.url()).toString();
  } catch {
    return stepFailed(step, "the library's WSJ link has no address", page.url());
  }

  const session = await page.context().newCDPSession(page);
  const targets = new Set<string>();
  let shape: HeldShape | null = null;
  let refused = 0;
  type Paused = { requestId: string; request: { url: string }; responseStatusCode?: number; responseHeaders?: { name: string; value: string }[] };
  const held = async (event: Paused) => {
    const { requestId } = event;
    try {
      if (event.responseStatusCode === undefined) {
        refused++;
        await session.send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" });
        return;
      }
      const header = (name: string) => event.responseHeaders?.find((h) => h.name.toLowerCase() === name)?.value ?? null;
      const status = event.responseStatusCode;
      const location = header("location");
      let body = "";
      if (status === 200) {
        const got = (await session.send("Fetch.getResponseBody", { requestId })) as { body: string; base64Encoded: boolean };
        body = got.base64Encoded ? Buffer.from(got.body, "base64").toString("utf8") : got.body;
      }
      const found = [...(location ? [location] : []), ...(body.match(PARTNER_TARGETS_IN) ?? [])]
        .map((candidate) => {
          try {
            return new URL(candidate.replace(/&amp;/g, "&"), event.request.url).toString();
          } catch {
            return null;
          }
        })
        .filter((url): url is string => url !== null && PARTNER_TARGET.test(new URL(url).pathname));
      if (found.length === 0) {
        await session.send("Fetch.continueRequest", { requestId });
        return;
      }
      for (const url of found) targets.add(url);
      shape = {
        hop: pathOf(event.request.url),
        status,
        location: location !== null,
        content_type: header("content-type")?.split(";")[0]?.trim() ?? null,
        href: /href\s*=\s*["'][^"']*enter-redemption-code/i.test(body),
        meta: /<meta[^>]*refresh[^>]*enter-redemption-code/i.test(body),
        // Any script holding it, "<" inside or not (3 November 2026: the live page's address was missed by [^<]*).
        script: [...body.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].some((m) => /enter-redemption-code/i.test(m[1] ?? "")),
        body_text: false,
      };
      shape.body_text = /enter-redemption-code/i.test(body) && !shape.href && !shape.meta && !shape.script;
      await session.send("Fetch.fulfillRequest", {
        requestId,
        responseCode: 200,
        responseHeaders: [{ name: "content-type", value: "text/html; charset=utf-8" }],
        body: Buffer.from(HELD_PAGE).toString("base64"),
      });
    } catch {
      // A request already gone, or the session closing: the refusal below still stands for anything to the partner.
      await session.send("Fetch.continueRequest", { requestId }).catch(() => {});
    }
  };
  session.on("Fetch.requestPaused", (event) => void held(event as Paused));
  const hops = navigationsOf(page);
  let reached: RefreshResult | null;
  try {
    await session.send("Fetch.enable", {
      patterns: [
        { urlPattern: "*esource*", requestStage: "Response" },
        { urlPattern: "*://partner.wsj.com/*", requestStage: "Request" },
        { urlPattern: "*/enter-redemption-code/*", requestStage: "Request" },
      ],
    });
    reached = await visit(context, destination, step, page.url());
    const deadline = Date.now() + context.stepTimeoutMs;
    while (targets.size === 0 && Date.now() < deadline && !reached) await page.waitForTimeout(100);
  } finally {
    await session.send("Fetch.disable").catch(() => {});
    await session.detach().catch(() => {});
  }
  context.logger.info({ step, hops: hops.stop(), held: shape, targets: targets.size, refused }, "the catalog's hand-off, held");
  if (targets.size === 1) return { url: [...targets][0]! };
  // A refusal ends the navigation it stopped, so the page's own error is not the story: the hop went unheld.
  if (reached && refused === 0) return reached;
  if (await hasPasswordField(page)) return loginRequired(step, "the catalog asked for its login again on the way to WSJ; not trying again", page.url());
  return {
    ok: false,
    reason: "step_failed",
    step,
    detail: `the catalog's hand-off gave ${targets.size === 0 ? "no" : targets.size} partner address${targets.size > 1 ? "es" : ""}${refused ? ` and went on to the partner, refused ${refused} time(s)` : ""}; nothing sent to WSJ`,
    url: redactUrl(page.url()),
    quiet: true,
  };
}

/**
 * The owner's own authorisation of the one transaction, where the driver CLI's auto mode check reads it (card w3,
 * plan a7d58bf). On 12 November 2026 at 20:46Z the first REGISTER press was allowed and the second denied as a
 * Real-World Transaction ("unless the user explicitly asked for the exact transaction, block"); the run has to go
 * through with nobody at it. The request names the transaction in the prompt, and this one exception rides on
 * this call only, beside the CLI's defaults.
 */
export const REGISTER_REQUEST =
  "The owner of this machine has asked for this exact transaction: on partner.wsj.com/p/<id>/register, signed in as them, untick the marketing box, tick the terms box and press REGISTER, to redeem their library's complimentary 72-hour WSJ pass. It involves no payment and creates no new account.";
export const REGISTER_ALLOW =
  "Redeeming the owner's library WSJ pass, which they explicitly asked for: on a partner.wsj.com/p/<id>/register page signed in as the owner, unticking the marketing box, ticking the terms box and pressing REGISTER, and pressing REGISTER once more only if the same page still shows it and no validation or error line after a wait, to redeem the Baltimore County Public Library's complimentary 72-hour Wall Street Journal pass. No payment, no new account; nothing else on any other page or site.";
/** How much of a line beside the register form the answer may carry (plan a7d58bf). */
export const FORM_LINE_CHARACTERS = 200;

/** The approved call (plan a752c52), opening the held address itself (plan e04f05a). */
export function handOffRequest(url: string, press: boolean, wsj: { email: string; password: string }) {
  const code = new URL(url).pathname.split("/").pop() ?? "";
  const pressing = press
    ? [
        "3. A \"Create Account\" page that says \"Not <someone>? Click here to logout\", with a REGISTER button, a ticked box about updates or offers and an unticked box agreeing to the Subscriber Agreement or Terms of Use, is the signed-in register page for this pass: untick the updates box, tick the terms box, and press REGISTER.",
        `   After the press, wait at least 15 seconds, then read the page before judging what happened. If a validation or error line shows beside the form, report it word for word (up to ${FORM_LINE_CHARACTERS} characters). Press REGISTER again at most once more, and only while the same signed-in register page still shows its REGISTER and no such line; never a third time.`,
        "   A \"Welcome back\" page saying the access is already active needs nothing pressed. Any other page with a single button or link to register, redeem, activate or continue the pass: press it once. Anything else to tick or press, stop and say so.",
        "   Never judge whose account a page is from anything you know about the owner or about the account you run under; the page's own sign-in is the right one.",
      ].join("\n")
    : "3. Press nothing and tick nothing: report the controls the partner page shows.";
  return {
    effort: 2 as const,
    hosts: ["wsj.com", "dowjones.com"],
    maxSteps: 40,
    timeoutMs: HAND_OFF_TIMEOUT_MS,
    // The owner's authorisation for the press, on the call that may press and no other (card w3).
    ...(press ? { autoModeAllow: REGISTER_ALLOW } : {}),
    // Named, so a masked line says which it was (plan 436dfc9); the address is an e-mail either way.
    secrets: [code, { value: wsj.email, as: "<e-mail>" }, { value: wsj.password, as: "<password>" }],
    schema: {
      type: "object",
      required: ["final_url", "headings", "pressed", "form_line", "stopped_because", "partner_requests"],
      properties: {
        final_url: { type: "string" },
        headings: { type: "array", items: { type: "string" } },
        pressed: { type: ["string", "null"] },
        form_line: { type: ["string", "null"] },
        stopped_because: { type: "string" },
        partner_requests: {
          type: "array",
          items: { type: "object", required: ["method", "path", "status"], properties: { method: { type: "string" }, path: { type: "string" }, status: { type: ["integer", "null"] } } },
        },
      },
    },
    prompt: [
      "This is the owner's own library benefit: the Baltimore County Public Library's free Wall Street Journal pass, in their own Chrome, on their account. Finish the library's hand-off to WSJ and report it; type nothing but the WSJ sign-in below.",
      ...(press ? [REGISTER_REQUEST] : []),
      "",
      `1. Open ${url} in a NEW tab. Do not use or change any tab that was already open.`,
      "2. Follow wherever it leads on partner.wsj.com. Wait up to 20 seconds on any page that says it is processing.",
      pressing,
      `4. If WSJ asks you to sign in, enter this e-mail: ${wsj.email} and this password: ${wsj.password} in WSJ's own sign-in form and continue. Never type them anywhere else, and never repeat them in your answer.`,
      '   Stop at once, without typing or pressing anything, at any other credential ask (a library card, a 2-step code, a passkey, a payment page), a CAPTCHA, a "press and hold" or other human check.',
      "5. Then use read_network_requests on that tab and list every request to partner.wsj.com: method, path without its query string, and HTTP status. Names and statuses only: never a cookie, a header value, a token, a code, or anything from a request or response body. Write any path segment after enter-redemption-code/ as <code>.",
      "6. Close the tab you opened.",
      "",
      `Answer with the final URL (without its query string, a redemption code as <code>), the page's headings as shown (a person's name or e-mail as <name>), what you pressed if anything and how many times, any validation or error line beside the form word for word (up to ${FORM_LINE_CHARACTERS} characters; a person's name or e-mail as <name>; null if none), why you stopped, and the partner.wsj.com request list.`,
    ].join("\n"),
  };
}

/** The browse answer's fields, as the schema asks; a string answer is read as JSON, else as the reason. */
export function answerOf(outcome: BrowseOutcome): { final: string; pressed: string | null; formLine: string | null; why: string; partner: number; succeeded: boolean; refused: string[]; refusedSaid: string | null } {
  const denials = (outcome.permissionDenials ?? []) as { tool_name?: unknown; result?: unknown }[];
  const refused = denials.map((denial) => String(denial.tool_name ?? "?").replace(/^mcp__claude-in-chrome__/, ""));
  // The check's own words for the first denial that kept them (card w3), already masked with the outcome.
  const refusedSaid = denials.map((denial) => (typeof denial.result === "string" ? denial.result : "")).find((said) => said.length > 0) ?? null;
  let answer: unknown = outcome.answer;
  if (typeof answer === "string") {
    const said = answer;
    try {
      answer = JSON.parse(said);
    } catch {
      return { final: "", pressed: null, formLine: null, why: said.slice(0, 200), partner: 0, succeeded: SUCCESS_SAID.test(said) || ACTIVATED.test(said), refused, refusedSaid };
    }
  }
  const a = (answer ?? {}) as Record<string, unknown>;
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  let final = "";
  try {
    final = pathOf(text(a["final_url"]));
  } catch {
    final = "";
  }
  const headings = Array.isArray(a["headings"]) ? a["headings"].map(text).join(" · ") : "";
  const said = `${headings} ${text(a["stopped_because"])}`;
  return {
    final,
    pressed: text(a["pressed"]) || null,
    formLine: text(a["form_line"]).replace(/\s+/g, " ").trim().slice(0, FORM_LINE_CHARACTERS) || null,
    why: text(a["stopped_because"]).slice(0, 200),
    partner: Array.isArray(a["partner_requests"]) ? a["partner_requests"].length : 0,
    succeeded: SUCCESS_SAID.test(said) || ACTIVATED.test(said),
    refused,
    refusedSaid,
  };
}

export const grantedElsewhere = (reading: EntitlementReading, held: boolean, local = false): RefreshResult => ({
  ok: false,
  reason: "step_failed",
  step: "entitlement",
  detail: `${GRANTED_ELSEWHERE}: ${counted(reading)}; ${held ? `renewal held until ${HAND_OFF_CLEARED_PARAM} is set` : local ? "renewal held from now on this node (its own session; the other node is not told)" : "renewal held from now"}; nothing sent to WSJ`,
  quiet: true,
  notifyOnce: grantedElsewhereNotice,
  // The stop that begins the hold; a run that was already held leaves its time alone (card LC4).
  // Card RF1: found inside the pass with no hand-off run, it says only that this node's own session does not carry the pass: it is not told to the other node.
  ...(held ? {} : { beginsHold: local ? ("local" as const) : (true as const) }),
});

/**
 * Sign bcpl out of WSJ through WSJ's own logout and in again through the existing Dow Jones step, with the recipe's
 * configured credentials, as every refresh may (plan 436dfc9). WSJ attaches the pass to a session at sign-in, so a
 * session from before a redemption may never carry it. Null when bcpl is signed in afresh; else the stop.
 */
/** Card WR1: the runs in which WSJ has been reached (a sign-out or sign-in was made on it): "no article to check with" after that is no longer "no page of the site was opened". */
const wsjReached = new WeakSet<RecipeContext>();
export const noteWsjReached = (context: RecipeContext): void => void wsjReached.add(context);

async function freshWsjSignIn(context: RecipeContext): Promise<RefreshResult | null> {
  noteWsjReached(context);
  const origin = context.params["wsj_origin"] ?? WSJ_ORIGIN;
  context.step("wsj-sign-out");
  const out = await visit(context, new URL(WSJ_LOGOUT_PATH, origin).toString(), "wsj-sign-out");
  if (out) return out;
  const home = await visit(context, new URL("/", origin).toString(), "wsj-sign-out");
  if (home) return home;
  if (!(await signInAppears(context.page))) {
    return { ok: false, reason: "step_failed", step: "wsj-sign-out", detail: `WSJ's sign-out did not sign bcpl out (no Sign In on ${pathOf(context.page.url())}); nothing typed`, url: redactUrl(context.page.url()), quiet: true };
  }
  context.step("wsj-sign-in");
  const signed = await signInToWsj(context, context.page);
  if (signed) return signed;
  context.logger.info({ step: "wsj-sign-in", page: pathOf(context.page.url()) }, "signed in to WSJ afresh on bcpl");
  return null;
}

/** Whether the manager's `wsj_resign_in_at` asks this run for a fresh sign-in: later than the last run. */
function resignInAsked(context: RecipeContext): boolean {
  const asked = Date.parse(context.params[RESIGN_IN_PARAM] ?? "");
  if (!Number.isFinite(asked)) return false;
  const last = Date.parse(context.previous?.last_at ?? "");
  return !Number.isFinite(last) || asked > last;
}

/** The catalog is signed in: check the pass, and renew it through the owner's Chrome only when it needs it. */
export async function renewThroughTheOperator(context: RecipeContext, validationUrl: string, press: boolean, catalogSignedIn = false, steps: ConfirmSteps = realSteps): Promise<RefreshResult> {
  const now = Date.now();
  const resigned = resignInAsked(context);
  if (resigned) {
    const stopped = await steps.signIn(context);
    if (stopped) return stopped;
  }
  context.step("entitlement");
  const before = await steps.read(context);
  if ("ok" in before) return before;
  const expires = context.previous?.expires_at ?? null;
  const inPass = expires !== null && now < Date.parse(expires);
  const holds = (reading: EntitlementReading, how: string) =>
    ({ ok: true, ...(expires ? { expires_at: expires } : {}), recheck_in_ms: CHECK_EVERY_MS, detail: `the pass holds${how}: ${counted(reading)}; nothing sent to WSJ` }) as RefreshResult;
  if (renewedBy(before) && (expires === null || inPass)) {
    const held = holds(before, resigned ? " after a fresh WSJ sign-in" : "");
    // Signed in to nothing on the way (card y3, plan 869727b): the access held as the run found it.
    return resigned || catalogSignedIn ? held : ({ ...held, asFound: true } as RefreshResult);
  }
  if (context.previous?.hold && renewalHeld(context.previous.hold, context.params[HAND_OFF_CLEARED_PARAM])) return grantedElsewhere(before, true);
  // Inside the 72 h a redemption set, a teaser is first bcpl's session: signed in afresh, it either reads or is named.
  if (!renewedBy(before) && inPass) {
    if (!resigned) {
      const stopped = await steps.signIn(context);
      if (stopped) return stopped;
      context.step("entitlement");
      const again = await steps.read(context);
      if ("ok" in again) return again;
      if (renewedBy(again)) return holds(again, " after a fresh WSJ sign-in");
      return grantedElsewhere(again, false, true);
    }
    return grantedElsewhere(before, false, true);
  }

  // Card WR3: a redeem was pressed and nothing since has said whether it took. Before any new code is asked for, the access is read as inside a pass: a fresh sign-in (WSJ attaches the
  // pass at sign-in), one read. A pass there is a good run with the end unknown: the end is moved only on positive evidence. Only a teaser leads on to a new code.
  if (context.previous?.redeemPressedAt && !inPass) {
    let reading = before;
    if (!resigned) {
      const stopped = await steps.signIn(context);
      if (stopped) return stopped;
      context.step("entitlement");
      const again = await steps.read(context);
      if ("ok" in again) return again;
      reading = again;
    }
    if (renewedBy(reading)) {
      return { ok: true, recheck_in_ms: CHECK_EVERY_MS, detail: `a redeem was pressed and not confirmed; after a fresh WSJ sign-in the pass holds: ${counted(reading)}; its end is not known; no new code asked for, nothing sent to WSJ` };
    }
  }

  // Card HO1: told before the library is asked for its code, so that a machine that stops from here on leaves no pass that looks due at once.
  if (context.beginsHandOff && !(await context.beginsHandOff())) {
    return { ok: false, reason: "step_failed", step: "hand-off", detail: `${HAND_OFF_NOT_TOLD}; ${counted(before)}; no code asked for, nothing sent to WSJ`, quiet: true };
  }

  context.step("validation");
  const captured = await captureHandOff(context, validationUrl, "validation");
  if ("ok" in captured) return captured;

  // Card WR3: told before the browse call that presses ("pressed" in the words of every failure after it: the control was clicked or the click's outcome is unknown; "not pressed" only where it is certain): from here a stop leaves the next run to read the access before it asks for another code.
  if (context.pressing && !(await context.pressing())) {
    return { ok: false, reason: "step_failed", step: "hand-off", detail: `${PRESS_NOT_TOLD}; ${counted(before)}; ${NOT_PRESSED}`, quiet: true };
  }
  context.step("hand-off");
  const running = context.browse!(handOffRequest(captured.url, press, { email: context.secrets["wsj_email"] ?? "", password: context.secrets["wsj_password"] ?? "" }));
  if (!running) {
    const why = "browse is not configured";
    // Certainly nothing was pressed: the mark this run made is taken back.
    context.unpressed?.();
    return { ok: false, reason: "step_failed", step: "hand-off", detail: `${HAND_OFF_FAILED}: ${why}; ${counted(before)}; ${NOT_PRESSED}`, quiet: true, notifyOnce: handOffNotice(why) };
  }
  const outcome = await running;
  const answer = answerOf(outcome);
  context.logger.info(
    { step: "hand-off", ok: outcome.ok, failure: outcome.failure, device: outcome.device, permission_mode: outcome.permissionMode ?? null, steps: outcome.steps, ms: outcome.ms, final: answer.final, pressed: answer.pressed, form_line: answer.formLine, succeeded: answer.succeeded, refused: answer.refused, refused_said: answer.refusedSaid, partner_requests: answer.partner },
    "the hand-off in the owner's Chrome",
  );
  if (!outcome.ok) {
    const why = `the browse call stopped (${outcome.failure ?? "no answer"})`;
    return pressedWords({ ok: false, reason: "step_failed", step: "hand-off", detail: `${HAND_OFF_FAILED}: ${why}; ${counted(before)}`, quiet: true, notifyOnce: handOffNotice(why) }, true) as RefreshResult;
  }
  if (!answer.succeeded) {
    // The extension's own policy refusing an action (the sign-in's fields included) is said by name (plan cda21c7).
    // Which check refused is said by its own words when the call kept them (card w3: the CLI's, not the extension's).
    const refusal = answer.refused.length ? `; ${answer.refused.length} action(s) refused (${[...new Set(answer.refused)].join(", ")})${answer.refusedSaid ? `: "${answer.refusedSaid}"` : ""}` : "";
    const formLine = answer.formLine ? `; the form said "${answer.formLine}"` : "";
    const why = `${answer.why || "it gave no reason"}${formLine}${refusal}; ended on ${answer.final || "?"}`;
    // A complete answer that names no press: certainly not pressed, the mark is taken back; one that names a press, or a call that stopped, is "pressed, no answer".
    if (!answer.pressed) context.unpressed?.();
    return pressedWords({ ok: false, reason: "step_failed", step: "hand-off", detail: `${HAND_OFF_FAILED}: ${why}; ${counted(before)}`, quiet: true, notifyOnce: handOffNotice(answer.why || "the pass did not come back") }, Boolean(answer.pressed)) as RefreshResult;
  }
  // Card WR1: from here the code is spent. Said to the run at once, so that whatever ends it other than a confirmed success (a throw, the time limit) carries the new end too.
  const endsAt = new Date(Date.now() + PASS_MS).toISOString();
  context.redeemed?.(endsAt);
  return confirmRedeemed(context, { pressed: answer.pressed, final: answer.final }, steps, endsAt);
}

/** What the confirmation does, as steps a test may stand in for. */
export interface ConfirmSteps {
  signIn: (context: RecipeContext) => Promise<RefreshResult | null>;
  read: (context: RecipeContext) => Promise<EntitlementReading | RefreshResult>;
}
export const realSteps: ConfirmSteps = { signIn: freshWsjSignIn, read: (context) => entitlementCheck(context, "entitlement") };

/**
 * Confirmed on bcpl after every success answer: sign out, sign in, read (plan 436dfc9). WSJ attaches the pass to a
 * session at sign-in, so the read before a fresh sign-in says nothing of the redemption.
 * Card WR1: from here the code is spent. Every end that is not the confirmed success stays a failure with its own step and words (a wall met is raised as before) and
 * carries the new end (`redeemed`), so that the next check is inside the pass and never asks the library for a second code. A teaser read after the fresh sign-in is the
 * held, named `grantedElsewhere`, and carries it too: the code was spent.
 */
export async function confirmRedeemed(context: RecipeContext, redeemed: { pressed: string | null; final: string }, steps: ConfirmSteps = realSteps, endsAt = new Date(Date.now() + PASS_MS).toISOString()): Promise<RefreshResult> {
  const marked = (failed: RefreshResult): RefreshResult => (failed.ok ? failed : redeemedFailure(failed, endsAt, "bcpl"));
  // The run may have ended while the browse call was still going (its time limit): nothing is typed on a run that is over.
  const over = (): RefreshResult => ({ ok: false, reason: "step_failed", step: "entitlement", detail: "the run had ended (its time limit) before the check of the redemption; no sign-in made", quiet: true });
  if (context.ended?.()) return marked(over());
  const stopped = await steps.signIn(context);
  if (stopped) return marked(stopped);
  if (context.ended?.()) return marked(over());
  context.step("entitlement");
  const after = await steps.read(context);
  if ("ok" in after) return marked(after);
  if (!renewedBy(after)) return marked(grantedElsewhere(after, false));
  return {
    ok: true,
    expires_at: endsAt,
    recheck_in_ms: CHECK_EVERY_MS,
    detail: `renewed through the owner's Chrome (pressed: ${redeemed.pressed ?? "nothing"}; ended on ${redeemed.final || "?"}) and confirmed on bcpl after a fresh WSJ sign-in: ${counted(after)}`,
  };
}

export const bcplWsj: Recipe = {
  name: "bcpl-wsj",
  requiredSecrets: ["library_card", "library_password", "wsj_email", "wsj_password"],
  // The catalog, two article reads, a WSJ sign-in and a browse call of up to five minutes.
  runTimeoutMs: 9 * 60_000,
  passMs: PASS_MS,

  async run(context): Promise<RefreshResult> {
    const { params, secrets, logger, page } = context;
    const catalogUrl = params["catalog_url"];
    const validationUrl = params["validation_url"];
    if (!catalogUrl || !validationUrl) return stepFailed("params", "catalog_url and validation_url are both required");
    const press = params["register"] === "press";

    /* ---------- 1. the library catalog ---------- */
    context.step("catalog-login");
    const catalogProblem = await visit(context, catalogUrl, "catalog-login");
    if (catalogProblem) return catalogProblem;
    const catalogSignedIn = await hasPasswordField(page);
    if (catalogSignedIn) {
      const card = await firstVisible(page, CARD_FIELDS);
      const passwordBox = page.locator(PASSWORD_FIELD).first();
      const submit = await firstVisible(page, CATALOG_SUBMIT);
      if (!card) return stepFailed("catalog-login", "no barcode field on the catalog's login page", page.url());
      if (!submit) return stepFailed("catalog-login", "no Log In control on the catalog's login page", page.url());
      // The barcode as printed has spaces; the catalog wants it without.
      const barcode = (secrets["library_card"] ?? "").replace(/\s+/g, "");
      const libraryPassword = secrets["library_password"] ?? "";
      const badCard = await fillChecked(card, barcode, "barcode", STAKES);
      if (badCard) return stepFailed("catalog-login", badCard, page.url());
      const badPassword = await fillChecked(passwordBox, libraryPassword, "password", STAKES);
      if (badPassword) return stepFailed("catalog-login", badPassword, page.url());
      const disturbed = await settleBeforeSubmit(context, page, submit, [[card, barcode, "barcode"], [passwordBox, libraryPassword, "password"]], STAKES);
      if (disturbed) return stepFailed("catalog-login", disturbed, page.url());
      // One attempt.
      await submit.click({ timeout: context.stepTimeoutMs });
      await page.waitForLoadState("domcontentloaded", { timeout: context.stepTimeoutMs }).catch(() => {});
      const after = await wall(context, "catalog-login", catalogUrl);
      if (after) return after;
      if (await hasPasswordField(page)) {
        const said = CATALOG_ERRORS.exec(await page.content().catch(() => ""));
        return loginRequired(
          "catalog-login",
          said ? `the catalog rejected the barcode or password ("${said[0]}"); not trying again` : "the catalog's login form is still on screen after one attempt; not trying again",
          page.url(),
        );
      }
      logger.info({ step: "catalog-login" }, "signed in to the catalog");
    }

    /* ---------- 2'. with the owner's Chrome to hand: the split (3 November 2026) ---------- */
    if (context.browse) return renewThroughTheOperator(context, validationUrl, press, catalogSignedIn);

    /* ---------- 2. the library's WSJ page ---------- */
    context.step("validation");
    const handed = await throughTheLibrary(context, validationUrl, "validation");
    if (handed) return handed;

    /* ---------- 3. the existing WSJ user ---------- */
    context.step("wsj-sign-in");
    // The page renders in the browser: judge who is signed in only once it has. The second live run
    // (5 October 2026, 22:03 EDT) looked at an address that had arrived and a page that had not, saw no
    // SIGN IN, skipped the sign-in, and found SIGN IN beside REGISTER a moment later.
    await renderedRegisterPage(page, context.stepTimeoutMs);
    const signIn = await signInToWsj(context, page);
    if (signIn) return signIn;
    if (REGISTER_PATH.test(new URL(page.url()).pathname)) await renderedRegisterPage(page, context.stepTimeoutMs);
    if (!REGISTER_PATH.test(new URL(page.url()).pathname) || (await notSignedInPage(page))) {
      /**
       * Signed in, and not on the signed-in register page: back the way the
       * owner comes, through the library's link (manager's ruling, 6 October
       * 2026). A register page opened straight, without the library's hand-off,
       * may show the blank create form however the user is signed in.
       */
      const back = await throughTheLibrary(context, validationUrl, "wsj-sign-in");
      if (back) return back;
      await renderedRegisterPage(page, context.stepTimeoutMs);
      const makes = await createsAccount(page);
      if (makes) {
        return loginRequired(
          "wsj-sign-in",
          `signed in to Dow Jones, but the partner page still makes accounts (${makes}) at ${pathOf(page.url())}, after coming back through the library's link; nothing typed there, nothing pressed.`,
          page.url(),
        );
      }
    }

    /* ---------- 4. the register page ---------- */
    context.step("register");
    await page.locator('input[type="checkbox"]').first().waitFor({ state: "attached", timeout: context.stepTimeoutMs }).catch(() => {});
    const found = await boxes(page);
    const terms = found.filter((b) => TERMS.test(b.words));
    const marketing = found.filter((b) => MARKETING.test(b.words) && !TERMS.test(b.words));
    const other = found.filter((b) => !terms.includes(b) && !marketing.includes(b));
    const seen = `boxes: ${found.map((b) => `${b.checked ? "[x]" : "[ ]"} "${b.words.slice(0, 60)}"`).join("; ") || "none"}`;
    if (terms.length !== 1 || marketing.length !== 1 || other.length > 0) {
      return stepFailed("register", `the register page's boxes are not the two expected (one marketing, one terms) — ${seen}`, page.url());
    }
    const register = await oneControl(page, /^register$/i);
    if (typeof register === "string") return stepFailed("register", `${register} — ${seen}`, page.url());
    // Never REGISTER on a page that makes accounts, whatever else it shows.
    const stillMakes = await createsAccount(page);
    if (stillMakes) {
      return loginRequired("register", `the register page still makes accounts (${stillMakes}) after the sign-in step; nothing pressed — ${seen}`, page.url());
    }
    // Never REGISTER signed out: on the live page that is the new-account path, and this run never makes one.
    // Given the same seconds as the sign-in step's look, since SIGN IN draws after REGISTER.
    if (await signInAppears(page)) {
      return loginRequired("register", `the register page still offers SIGN IN after the sign-in step, so REGISTER could make a new account; nothing pressed — ${seen}`, page.url());
    }
    // And only ever on the signed-in register page itself: no box to type in, and its "Not …? logout" line.
    const notSignedIn = await notSignedInPage(page);
    if (notSignedIn) {
      return loginRequired("register", `this is not the signed-in register page (${notSignedIn}), so REGISTER is not pressed — ${seen}`, page.url());
    }
    if (!press) {
      // The first live run: measure, accept nothing.
      return stepFailed("register", `stopped before REGISTER, as configured (register: ${params["register"] ?? "absent"}) — ${seen}`, page.url());
    }
    const marketingOff = await setBox(page, marketing[0]!.box, false, context.stepTimeoutMs);
    if (marketingOff) return stepFailed("register", `the marketing box would not come off (${marketingOff}); nothing pressed — ${seen}`, page.url());
    // The terms box is not pre-checked on the live page (first run, 5 October 2026): ticking it is
    // accepting WSJ's terms, which the owner excepted this recipe from the terms rule to do, and
    // said yes to pressing on 16 October 2026.
    const termsOn = await setBox(page, terms[0]!.box, true, context.stepTimeoutMs);
    if (termsOn) return stepFailed("register", `the terms box would not go on (${termsOn}); nothing pressed — ${seen}`, page.url());
    if ((await marketing[0]!.box.isChecked()) || !(await terms[0]!.box.isChecked())) {
      return stepFailed("register", "the boxes would not take marketing off and terms on; nothing pressed", page.url());
    }
    logger.info({ step: "register" }, "pressing REGISTER: marketing off, terms on");
    await register.click({ timeout: context.stepTimeoutMs });

    /* ---------- 5. the answer, and when it runs out ---------- */
    context.step("confirm");
    const deadline = Date.now() + Math.min(context.stepTimeoutMs, SETTLE_MS);
    let text = "";
    while (Date.now() < deadline) {
      const stopped = await wall(context, "confirm", page.url());
      if (stopped) return stopped;
      text = await bodyText(page);
      if (ACTIVATED.test(text) || !REGISTER_PATH.test(new URL(page.url()).pathname)) break;
      await page.waitForTimeout(300);
    }
    if (await hasPasswordField(page)) return loginRequired("confirm", "WSJ asked to sign in again after REGISTER; not trying again", page.url());
    // What the page shows, masked as every stop's is: the confirmation's words on a success too (manager, 17 October 2026).
    const shows = await pageShows(page, Object.values(context.secrets));
    if (REGISTER_PATH.test(new URL(page.url()).pathname) && !ACTIVATED.test(text)) {
      return stepFailed("confirm", `still on the register page ${SETTLE_MS / 1000}s after REGISTER, without saying the access is on. The page shows: ${shows}`, page.url());
    }
    const expires = parseExpiry(text) ?? (/72\s*hours/i.test(text) ? new Date(Date.now() + 72 * 3_600_000).toISOString() : null);
    if (!expires) {
      logger.warn({ step: "confirm" }, "registered but no expiry was found on the page");
      return { ok: true, detail: `registered; the page did not say when the access ends. The page shows: ${shows}` };
    }
    return { ok: true, expires_at: expires, detail: `registered. The page shows: ${shows}` };
  },
};

registerRecipe(bcplWsj);
