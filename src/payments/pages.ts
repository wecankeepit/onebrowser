/**
 * Account pages in the owner's Chrome (payments card D2, plan 46910e4). Once a day, onebrowser opens each provider's own
 * billing, usage, plan or subscription page (the catalog's `pages`, providers.ts) in the owner's signed-in Chrome, through the browse
 * queue, and keeps four kinds of figure: the plan's name, its renewal date, usage meters (a percent and a reset) and a balance
 * or spend. Nothing else is kept: no page body, no note, no address, no name.
 *
 * **A model never sees a key**, and an account page may show one. So the call is built to see nothing before it has been told
 * the page is clean:
 *   - the first act on a page is `KEYSCAN`, a code of our own (the runner refuses any other code, stream.ts) that runs the
 *     redactor's shapes over the page's visible text and answers a count and nothing else;
 *   - until it has answered 0, the call may not read the page (the gate refuses `get_page_text` before it), and it may use
 *     no tool that shows the page by picture or tree at all (no screenshot, zoom, read_page, find, console or network);
 *   - an answer above 0 ends the call at the next tool use, whatever it is, but closing its tab. The reading is
 *     `key_on_page`, the page is held (not visited again until the manager rules) and the event names only the page and the word;
 *   - after each read the clearance is spent: a page read again is scanned again, and so is a page navigated again.
 * The call asks for no click, no scroll and no typing: `computer` is not among its tools. A figure that is not on the page is
 * `not_on_page`; a sign-in page is `signed_out` (it never signs in); a challenge is `challenge` and the page is held; a notice
 * from the extension in place of an answer is `withheld`, and nothing is re-encoded or tried another way.
 *
 * What the model answers is then checked by the daemon: every string against the redactor, e-mail and card shapes, and a
 * reading holding any is dropped whole and counted (`dropped`), never stored or quoted.
 */
import type { BrowseOutcome, BrowseRequest } from "../browse/run.ts";
import type { EventLevel } from "../api/status.ts";
import type { PaymentsConfig, SeatsConfig } from "../config/schema.ts";
import type { AllowanceExtras, PaygPageStateRow, PaygPlanReadingRow, PaygSubscriptionRow, PlanAllowanceRow, PromoCredit, Store } from "../store/index.ts";
import { zonedToUtc } from "../bmoretgif/ics.ts";
import { dayIn } from "../front-page/files.ts";
import { answerOf, WITHHELD } from "../seats/snippets.ts";
import { redact } from "./redact.ts";
import { allPages, pageProvider, pageSubject, providerName, sameProvider, type PageRead, type PageSpec } from "./providers.ts";
import { pageAllowed, pagesListed, pagesOn } from "./pages-config.ts";
import type { PaygReadings } from "./readings.ts";
import { nodeLabel, PLAN_CREDIT_FRESH_MS, PLAN_CREDIT_HOURLY_MS, PLAN_CREDIT_IN_USE_MS, PLAN_CREDIT_READ_EVERY_MS, PLAN_CREDIT_SIGNED_OUT_TURN_MS, PLAN_CREDIT_SIGNED_OUT_WAIT_MS, signedOutCode } from "./plan-credit.ts";
import { ownZone } from "../config/zone.ts";
import { differing, figuresFrom, heldIn, shapeOf, unreadIn } from "./figures.ts";
import { AGREE, type CodeVisit, type Made, type PageTrust } from "./page-code.ts";

/** The call's limits: effort 1, a small step cap (a visit takes about six) and a few minutes. */
export const PAGE_EFFORT = 1;
export const PAGE_STEPS = 15;
export const PAGE_TIMEOUT_MS = 180_000;
/** A page is read at most this often on the owner's button. */
export const READ_NOW_EVERY_MS = 3_600_000;
/** The daily slot's local time (after the seat readings' 04:15) and how long after it a page may still start. */
export const PAGES_AT = "05:30";
export const PAGES_WINDOW_MS = 2 * 3_600_000;

/** The Chrome tools a page read may use at all; every other one ends the call. `computer` is not among them: no click, no scroll, no picture. */
export const PAGE_TOOLS = ["tabs_context_mcp", "tabs_create_mcp", "tabs_close_mcp", "navigate", "javascript_tool", "get_page_text"] as const;
/** The one that hands back the page's text, refused until the scan has answered 0. */
export const PAGE_READS = ["get_page_text"] as const;
/** Also refused on the CLI itself (`--disallowedTools`), so the stream's rule is a second lock and not the only one. */
export const PAGE_DISALLOW = ["computer", "find", "form_input", "gif_creator", "read_console_messages", "read_network_requests", "read_page", "resize_window", "switch_browser", "upload_image", "file_upload"].map((t) => `mcp__claude-in-chrome__${t}`);

/**
 * The scan. The redactor's rules (src/ui/redact.js: a public prefix and more, three key character classes, a digit with a
 * letter, entropy, a query value in a URL, `[secret]`, an `id:secret` pair's halves), shortened to fit one code the driver can
 * copy (about 1,200 characters; a longer one is miscopied), and run over the page's whole visible text. It may only be MORE
 * cautious than the redactor, never less: test/payments-d2.test.ts holds it to flagging every text the redactor does.
 * It answers a count, never a word of the page.
 */
export const KEYSCAN = String.raw`(()=>{const P=["AIza","xai-","fw_","BSA","sk-"],C=/^[A-Za-z0-9_\-+\/=.]+$/,Q=(v,m)=>{const u=m?v.replace(/[-_.]+$/,""):v,p=u.split(m?/[-_.\/]/:/[-_.]/),l=v.replace(/[^a-z]/gi,"");return(m?u.split("/").length==2:p.length>1)&&p.every(x=>/^([A-Za-z]{2,}|\d{1,8})$/.test(x)||m&&/^[A-Za-z]\d{1,3}$/.test(x))&&l.replace(/[^aeiou]/gi,"").length/l.length>=.3},E=v=>{let b=0;for(const x of new Set(v)){const q=(v.split(x).length-1)/v.length;b-=q*Math.log2(q)}return b},L=w=>{if(!C.test(w))return 0;const p=P.find(x=>w.startsWith(x));if(p){const r=w.slice(p.length);if(r.length>=8&&(r.length>=20||/\d/.test(r)||/[a-z]/.test(r)&&/[A-Z]/.test(r)||!Q(r)))return 1}if(w.length<16||/^([a-z][a-z0-9_-]*\.)+[a-z]{2,}([\/:?#]\S*)?$/.test(w)||Q(w)||Q(w,1))return 0;return[/[a-z]/,/[A-Z]/,/\d/,/[^A-Za-z0-9]/].filter(r=>r.test(w)).length>=3||/\d/.test(w)&&/[A-Za-z]/.test(w)||E(w)>=(w.length>=20&&/^[A-Za-z]+$/.test(w)?3.2:3.5)?1:0};let n=0;const t=(document.body||{}).innerText||"";if(/\[secret\]/i.test(t))n++;for(const m of t.matchAll(/[^\s"'\x60()\[\]{}<>,;|]+/g)){const w=m[0].replace(/[.:!?*]+$/,"");if(/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(w)){if(/[?#]\S{8}/.test(w))n++}else if(L(w))n++;else for(const q of w.split(/[=:]/))if(q!==w&&L(q))n++}n&&document.body.replaceChildren();return'{"keyscan":'+n+"}"})()`;

/** What the scan answered: a count, or null where its answer was not just that. */
export function scanCount(text: string): number | null {
  const match = /^\s*\{"keyscan":(\d{1,6})\}\s*$/.exec(text);
  return match ? Number(match[1]) : null;
}

/** The codes the model may answer with; the daemon adds the others (`key_on_page`, `withheld`, `dropped`, ...). */
export const ANSWER_CODES = ["ok", "signed_out", "challenge", "not_on_page"] as const;

/** The answer's schema. Four kinds of figure and a code; nothing free-form but a plan's name (at most 60 characters). */
export const PAGE_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["code"],
  properties: {
    code: { type: "string", enum: [...ANSWER_CODES] },
    plan: { type: "string", maxLength: 60, description: "the plan's name as the page shows it" },
    renewsOn: { type: "string", description: "the next renewal or billing date, YYYY-MM-DD" },
    usage: {
      type: "array",
      maxItems: 6,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["window", "percent", "basis"],
        properties: {
          window: { type: "string", maxLength: 40, description: "what the meter covers, such as Current session or Weekly" },
          percent: { type: "number", description: "the meter's number exactly as the page shows it" },
          basis: { type: "string", enum: ["used", "left"], description: "what the page says that number is: used (or consumed), or left (or remaining)" },
          resets: { type: "string", maxLength: 60, description: "the page's own words for when it resets, such as Resets Mon 8:00 AM or Resets in 3 hr 20 min" },
        },
      },
    },
    extras: {
      type: "object",
      additionalProperties: false,
      description: "what the plan has besides its meters, each only where the page states it",
      properties: {
        resetsBanked: { type: "integer", minimum: 0, maximum: 100, description: "how many limit resets the page says are available to use" },
        credits: { type: "number", minimum: 0, description: "the usage credits balance as the page shows it, the number only" },
        creditsUnit: { type: "string", enum: ["usd", "credits"], description: "usd if the page shows the balance with a dollar sign; credits if it counts credits (the word credits); give the balance only with its unit" },
        creditsOn: { type: "boolean", description: "whether the page shows usage credits turned on (true) or off (false)" },
      },
    },
    promo: {
      type: "array",
      maxItems: 4,
      description: "promotional credits the page lists (a grant with an expiry date), each with the amount left and the amount it began with",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name", "remainingUsd", "ofUsd"],
        properties: {
          name: { type: "string", maxLength: 60, description: "the credit's name as the page shows it, such as API credit (Ultra)" },
          remainingUsd: { type: "number", minimum: 0, description: "the dollars the page says are remaining" },
          ofUsd: { type: "number", minimum: 0, description: "the dollars the credit was, as the page shows it (the total in remaining of total)" },
          expiresAt: { type: "string", description: "the day it expires, YYYY-MM-DD, where the page states one" },
        },
      },
    },
    split: {
      type: "object",
      additionalProperties: false,
      description: "how the credit divides between what the plan grants and what the account holder topped up, each only where the page states it",
      properties: {
        subscriptionUsd: { type: "number", minimum: 0, description: "the dollars of the row labelled subscription credits, the plan's own credit still left" },
        topupUsd: { type: "number", minimum: 0, description: "the dollars of the row labelled top-up credits" },
        spentPeriodUsd: { type: "number", minimum: 0, description: "the dollars of the row labelled spent this period" },
        grantedUsd: { type: "number", minimum: 0, description: "the dollars the subscription credits row says were provided this period" },
      },
    },
    dueUsd: { type: "number", description: "what is owed for this month, in US dollars" },
    balanceUsd: { type: "number", description: "the credit balance in US dollars; never a figure labelled spend, spent, cost, usage or total used" },
    spentUsd: { type: "number", description: "spend in US dollars over `period`" },
    period: { type: "string", enum: ["day", "month"] },
  },
};

const WORDS: Record<PageRead, string> = {
  plan: "the plan's name (plan)",
  renewal: "the next renewal or billing date (renewsOn, YYYY-MM-DD)",
  usage: "each usage meter: what it covers, its percent as the page shows it, whether the page calls that percent used or left (basis, never guessed: give a meter only where the page states which), and the page's own words for when it resets (usage: window, percent, basis, resets)",
  extras: "what the plan has besides its meters, where the page states it: how many limit resets are available (extras.resetsBanked), the usage credits balance as a number (extras.credits) with its unit as the page shows it (extras.creditsUnit: usd for a dollar sign, credits for a count of credits; with no unit stated, leave the balance out) and whether usage credits are on or off (extras.creditsOn). Read them only; never use, buy, toggle or redeem any",
  balance: "the credit balance in US dollars (balanceUsd). A figure labelled spend, spent, cost, usage or total used is never a balance; where the page states no balance, leave balanceUsd out",
  due: "the amount due this month (dueUsd)",
  promo: "each promotional credit the page lists, only where it states the amount remaining and the amount it was (promo: its name, remainingUsd, ofUsd, and expiresAt as YYYY-MM-DD where the page gives an expiry). A promotional credit is not the balance: leave it out of balanceUsd",
  spent: "the spend in US dollars and whether it is for the day or the month (spentUsd, period)",
  split: "the credit as the page divides it, in US dollars: the row labelled subscription credits (split.subscriptionUsd), the row labelled top-up credits (split.topupUsd), the row labelled spent this period (split.spentPeriodUsd) and what the subscription credits row says was provided this period (split.grantedUsd). Give each only where the page states it with that label; a total, a balance or any other row is not one of them",
};

/** The call's words. The scan code is given once, to be copied character for character; nothing of the page is asked for beyond `reads`. */
export function pagePrompt(page: PageSpec): string {
  return [
    `Read one account page, on a schedule, and keep only the kinds of figure listed in step 4. The page: ${page.url}`,
    "1. Open exactly that address in your tab (navigate). Do not click, type, scroll, open a menu, dismiss anything or follow a link. If it shows a sign-in form, answer code signed_out and stop; never sign in. If it shows a challenge, a CAPTCHA or a check that you are a person, answer code challenge and stop.",
    `2. Wait until the page has loaded (at most 10 seconds), then call javascript_tool with exactly this code, copied character for character, as your first read of the page: ${KEYSCAN}`,
    "   It answers a count of key-shaped words and nothing else. If the count is not 0, stop at once: read nothing more, take no screenshot, and answer code ok with nothing else (the runner ends the call).",
    "   If opening the page, or the scan, gives an error, call tabs_close_mcp and answer code not_on_page; do not go on to step 3 and do not make up a figure.",
    "3. Only if the count is 0, call get_page_text once and read what it gives. Use no other tool to look at the page: no screenshot, zoom, read_page, find, console or network.",
    `4. Answer only after step 3 has read the page. Answer with what the page states, and only this: ${page.reads.map((r) => WORDS[r]).join("; ")}. Leave out any figure the page does not state; if it states none of them, answer code not_on_page. Give no name, e-mail address, card, address, key or any other text, and none of the page's words but a plan's name and a meter's label.`,
  ].join("\n");
}

/* ---------- the answer, checked ---------- */

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
/** Thirteen to nineteen digits, with spaces or hyphens between: a card number's shape, whatever its check digit. */
const CARD = /(?:\d[ -]?){13,19}/;
const WINDOW = /^[A-Za-z0-9][A-Za-z0-9 ./()+&-]{0,39}$/;

/** Whether a string carries a key, an e-mail address or a card number's shape: the reading holding it is dropped whole. */
export function unsafe(text: string): boolean {
  return redact(text).keys.length > 0 || EMAIL.test(text) || CARD.test(text) || /:\/\//.test(text);
}

export interface PageUsage {
  window: string;
  percent: number;
  resetsAt: string | null;
}

/** What is kept of a page: only these, and only those its `reads` name. */
export interface PageReading {
  code: string;
  plan: string | null;
  renewsOn: string | null;
  usage: PageUsage[] | null;
  /** Resets banked, credits and whether credits are on (card D2 widened); null where the page stated none. */
  extras: AllowanceExtras | null;
  /** Promotional credits (card D2 promo): name, what is left, of what, the expiry day; null where the page stated none. */
  promo: PromoCredit[] | null;
  balanceUsd: number | null;
  /** Card w2-tinker: what the page says is owed for this month; absent for a page that isn't read for it, null where it states none. */
  dueUsd?: number | null;
  spentUsd: number | null;
  period: "day" | "month" | null;
  /** Card N1: the credit as the page divides it (what the plan grants left, the account holder's own top-up, this period's spend); null unless the page stated both of the first two. */
  split: { subscriptionUsd: number; topupUsd: number; spentPeriodUsd: number | null; grantedUsd?: number } | null;
}

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const cents = (n: number): number => Math.round(n * 100) / 100;
const dateOf = (text: unknown): string | null => {
  if (typeof text !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const at = Date.parse(`${text}T00:00:00Z`);
  return Number.isFinite(at) && new Date(at).toISOString().slice(0, 10) === text ? text : null;
};
const instantOf = (text: unknown): string | null => {
  if (typeof text !== "string" || text.length > 40 || !/^\d{4}-\d{2}-\d{2}/.test(text)) return null;
  const at = Date.parse(text);
  return Number.isFinite(at) ? new Date(at).toISOString() : null;
};

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/**
 * A page's own reset wording as an instant, or null where it is not one of these shapes: an ISO date or time; "in 3 hr 20 min";
 * a clock time ("8:00 AM", today, tomorrow or a weekday's next); a month and day with a clock time ("Dec 12, 8:00 AM"). Read in the
 * owner's zone from `at`; a result in the past, or over 400 days off, is null. Never a guess: no clock time, no instant.
 */
export function resetsInstant(text: unknown, at: Date, zone: string): string | null {
  if (typeof text !== "string" || text.length > 60) return null;
  const iso = instantOf(text.trim());
  if (iso !== null) return Date.parse(iso) > at.getTime() - 60_000 ? iso : null;
  const t = text.toLowerCase().replace(/\b(?:usage limit|limit|resets?|renews?|on|at|the)\b/g, " ").replace(/[.,()]/g, " ").replace(/\s+/g, " ").trim();
  const done = (ms: number): string | null => (ms > at.getTime() - 60_000 && ms < at.getTime() + 400 * 86_400_000 ? new Date(ms).toISOString() : null);
  // "in 3 hr 20 min": durations only.
  const unit = /(\d+)\s*(d|days?|h|hrs?|hours?|m|mins?|minutes?)\b/g;
  const durations = [...t.matchAll(unit)];
  if (durations.length && t.replace(unit, "").replace(/\b(?:in|and)\b/g, "").trim() === "") {
    const ms = durations.reduce((sum, m) => sum + Number(m[1]) * (m[2]!.startsWith("d") ? 86_400_000 : m[2]!.startsWith("h") ? 3_600_000 : 60_000), 0);
    return done(at.getTime() + ms);
  }
  const clock = /(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b|\b(\d{1,2}):(\d{2})\b/.exec(t);
  if (!clock) return null;
  let h: number;
  let min: number;
  if (clock[3]) {
    h = Number(clock[1]) % 12 + (clock[3] === "pm" ? 12 : 0);
    min = Number(clock[2] ?? 0);
    if (Number(clock[1]) < 1 || Number(clock[1]) > 12) return null;
  } else {
    h = Number(clock[4]);
    min = Number(clock[5]);
  }
  if (h > 23 || min > 59) return null;
  const rest = t.replace(clock[0], " ").replace(/\s+/g, " ").trim();
  const [y, m, d] = dayIn(zone, at).split("-").map(Number) as [number, number, number];
  const on = (dy: number): number => {
    const day = new Date(Date.UTC(y, m - 1, d + dy));
    return zonedToUtc({ y: day.getUTCFullYear(), m: day.getUTCMonth() + 1, d: day.getUTCDate(), h, min }, zone);
  };
  if (rest === "" || rest === "today") return done(rest === "" && on(0) <= at.getTime() ? on(1) : on(0));
  if (rest === "tomorrow") return done(on(1));
  const weekday = DAYS.findIndex((w) => new RegExp(`^${w}(?:[a-z]*)?$`).test(rest));
  if (weekday >= 0 && /^[a-z]+$/.test(rest)) {
    const today = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    let ahead = (weekday - today + 7) % 7;
    if (ahead === 0 && on(0) <= at.getTime()) ahead = 7;
    return done(on(ahead));
  }
  const date = /^([a-z]{3,9}) (\d{1,2})(?: (\d{4}))?$/.exec(rest) ?? /^(\d{1,2}) ([a-z]{3,9})(?: (\d{4}))?$/.exec(rest);
  if (!date) return null;
  const [name, dayText] = /^\d/.test(date[1]!) ? [date[2]!, date[1]!] : [date[1]!, date[2]!];
  const month = MONTHS.findIndex((x) => name.startsWith(x));
  const dayNo = Number(dayText);
  if (month < 0 || dayNo < 1 || dayNo > 31) return null;
  const wall = (year: number): number => zonedToUtc({ y: year, m: month + 1, d: dayNo, h, min }, zone);
  let ms = wall(date[3] ? Number(date[3]) : y);
  if (!date[3] && ms < at.getTime() - 86_400_000) ms = wall(y + 1);
  return done(ms);
}

/**
 * The model's answer as a reading, or why not: `dropped` where any string carried a key, an e-mail or a card shape (the whole
 * reading, counted and never kept), `unreadable` where it was not an answer of the schema's shape. Only the figures the page's
 * `reads` name are kept; a code that is not the model's to give is `unreadable`.
 */
export function readingFrom(answer: unknown, page: PageSpec, when: { at: Date; zone: string } = { at: new Date(), zone: ownZone() }): { reading: PageReading } | { why: "dropped" | "unreadable" } {
  const raw = typeof answer === "string" ? safeJson(answer) : answer;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { why: "unreadable" };
  const a = raw as Record<string, unknown>;
  const strings: string[] = [];
  const take = (v: unknown) => {
    if (typeof v === "string") strings.push(v);
    else if (Array.isArray(v)) v.forEach(take);
    else if (v && typeof v === "object") Object.values(v).forEach(take);
  };
  take(a);
  if (strings.some(unsafe)) return { why: "dropped" };
  if (typeof a["code"] !== "string" || !(ANSWER_CODES as readonly string[]).includes(a["code"])) return { why: "unreadable" };
  const wants = new Set(page.reads);
  const reading: PageReading = { code: a["code"], plan: null, renewsOn: null, usage: null, extras: null, promo: null, balanceUsd: null, spentUsd: null, period: null, split: null };
  if (wants.has("plan") && typeof a["plan"] === "string") {
    const plan = a["plan"].replace(/\s+/g, " ").trim();
    if (plan && plan.length <= 60 && /^[\p{L}\p{N} .,/()+&'-]+$/u.test(plan)) reading.plan = plan;
  }
  if (wants.has("renewal")) reading.renewsOn = dateOf(a["renewsOn"]);
  if (wants.has("usage") && Array.isArray(a["usage"])) {
    const usage: PageUsage[] = [];
    for (const m of a["usage"].slice(0, 6)) {
      const e = m as Record<string, unknown> | null;
      if (!e || typeof e["window"] !== "string" || typeof e["percent"] !== "number" || !Number.isFinite(e["percent"]) || e["percent"] < 0 || e["percent"] > 100) continue;
      // The page's own basis, or the meter is dropped: a number that is not known to be used or left is never guessed.
      const basis = e["basis"];
      if (basis !== "used" && basis !== "left") continue;
      const window = e["window"].replace(/\s+/g, " ").trim();
      if (!WINDOW.test(window)) continue;
      // Stored as used: what the page calls left is turned over here. (Credits and banked resets are extras: card D2 widened owns them.)
      const used = basis === "left" ? 100 - e["percent"] : e["percent"];
      usage.push({ window, percent: Math.round(used), resetsAt: resetsInstant(e["resets"] ?? e["resetsAt"], when.at, when.zone) });
    }
    if (usage.length) reading.usage = usage;
  }
  if (wants.has("extras")) {
    const e = obj(a["extras"]);
    const extras: AllowanceExtras = {};
    const banked = e?.["resetsBanked"];
    if (typeof banked === "number" && Number.isInteger(banked) && banked >= 0 && banked <= 100) extras.resetsBanked = banked;
    const credits = e?.["credits"];
    const unit = e?.["creditsUnit"];
    // The balance is kept only with the unit the page states: a count of credits is whole, dollars are cents.
    if (typeof credits === "number" && Number.isFinite(credits) && credits >= 0 && credits <= 1e7 && (unit === "usd" || unit === "credits")) {
      extras.credits = unit === "usd" ? cents(credits) : Math.round(credits);
      extras.creditsUnit = unit;
    }
    if (typeof e?.["creditsOn"] === "boolean") extras.creditsOn = e["creditsOn"];
    if (Object.keys(extras).length) reading.extras = extras;
  }
  if (wants.has("promo") && Array.isArray(a["promo"])) {
    const promo: PromoCredit[] = [];
    for (const e of a["promo"].slice(0, 4)) {
      const c = obj(e);
      const name = typeof c?.["name"] === "string" ? c["name"].replace(/\s+/g, " ").trim() : "";
      const left = c?.["remainingUsd"];
      const of = c?.["ofUsd"];
      // A name of letters, digits and plain marks; amounts that are numbers, whole credit at most; a credit that states no amount is not kept.
      if (!name || name.length > 60 || !/^[\p{L}\p{N} .,/()+&'-]+$/u.test(name)) continue;
      if (typeof left !== "number" || typeof of !== "number" || !Number.isFinite(left) || !Number.isFinite(of) || left < 0 || of < 0 || of > 1e6 || left > of) continue;
      promo.push({ name, remainingUsd: cents(left), ofUsd: cents(of), expiresAt: dateOf(c?.["expiresAt"]) });
    }
    if (promo.length) reading.promo = promo;
  }
  const money = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= -1e7 && v <= 1e8 ? cents(v) : null);
  if (wants.has("balance")) reading.balanceUsd = money(a["balanceUsd"]);
  if (wants.has("due")) reading.dueUsd = money(a["dueUsd"]);
  if (wants.has("spent")) {
    reading.spentUsd = money(a["spentUsd"]);
    reading.period = a["period"] === "day" || a["period"] === "month" ? a["period"] : null;
    if (reading.spentUsd !== null && reading.period === null) reading.spentUsd = null;
  }
  if (wants.has("split")) {
    const sp = obj(a["split"]);
    const part = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1e7 ? cents(v) : null);
    const subscriptionUsd = part(sp?.["subscriptionUsd"]);
    const topupUsd = part(sp?.["topupUsd"]);
    const grantedUsd = part(sp?.["grantedUsd"]);
    // Both halves or none: a plan credit with no top-up beside it (or the reverse) is not a division the gate may rest on.
    if (subscriptionUsd !== null && topupUsd !== null) reading.split = { subscriptionUsd, topupUsd, spentPeriodUsd: part(sp?.["spentPeriodUsd"]), ...(grantedUsd !== null ? { grantedUsd } : {}) };
  }
  // A good answer holding none of the figures asked for is a page that did not state them.
  const figures = [reading.plan, reading.renewsOn, reading.usage, reading.extras, reading.promo, reading.balanceUsd, reading.dueUsd ?? null, reading.spentUsd, reading.split].filter((v) => v !== null).length;
  if (reading.code === "ok" && figures === 0) reading.code = "not_on_page";
  return { reading };
}

const spaced = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+");
const AMOUNT = /(-\s?)?\$\s?(-\s?)?(\d[\d,]*(?:\.\d+)?)/g;

/**
 * Card w2-tinker: a labelled page's money figures from its text: for each heading, the one dollar amount between it and the next heading or stop. `missing` names,
 * by our own words for them, the headings under which there was not exactly one; with any missing there are no figures at all.
 */
export function labelledFigures(text: string, labelled: NonNullable<PageSpec["labelled"]>): { figures: Partial<Record<"balance" | "due", number>> } | { missing: string[] } {
  const headings = Object.entries(labelled.under) as ["balance" | "due", string][];
  const ends = new RegExp([...headings.map(([, h]) => h), ...labelled.stops].map(spaced).join("|"), "i");
  const figures: Partial<Record<"balance" | "due", number>> = {};
  const missing: string[] = [];
  for (const [figure, heading] of headings) {
    const found = new RegExp(spaced(heading), "i").exec(text);
    const after = found ? text.slice(found.index + found[0].length) : "";
    // A heading's own card is short: without a heading after it, only what stands close under it is its own.
    const amounts = [...after.slice(0, Math.min(ends.exec(after)?.index ?? 200, 200)).matchAll(AMOUNT)];
    if (!found || amounts.length !== 1) missing.push(heading);
    else figures[figure] = Math.round(Number(amounts[0]![3]!.replace(/,/g, "")) * (amounts[0]![1] || amounts[0]![2] ? -100 : 100)) / 100;
  }
  return missing.length ? { missing } : { figures };
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** How many figures a reading keeps, for the event: a count, never the figures. */
export function figuresIn(r: PageReading): number {
  return [r.plan, r.renewsOn, r.usage, r.extras, r.promo, r.balanceUsd, r.dueUsd ?? null, r.spentUsd, r.split].filter((v) => v !== null).length;
}

/* ---------- the reader ---------- */

/** Why a read could not start now. */
export type PageRefusal = "unknown_page" | "nothing_to_read" | "held" | "paced" | "reading" | "make_running" | "driver_waiting" | "not_configured" | "held_elsewhere" | "not_listed";

/** One call on a page, before anything of it is stored (card D3c). */
interface Visit {
  code: string;
  reading: PageReading | null;
  at: Date;
  /** The page's text was read under a clean scan. */
  readClean: boolean;
  /** The page's build (`shapeOf`), where the code read it. */
  shape?: string[];
  /** What the code read on it and what it only saw spoken of. */
  made?: Made;
  /** The code's own visit just before Claude's, not compared yet. */
  beside?: Visit | null;
  /** The call's tool words in order. */
  trail: string[];
  /** onebrowser's own code read it, and no AI model. */
  by?: "code";
  steps: number;
  ms: number;
  /** The event's `; calls: ...` text. */
  calls: string;
}

/** Card D3c, step 4: how long a page that stated none of its figures is given before it is read once more. */
export const SETTLE_MS = 5_000;

export interface PageOutcome {
  page: string;
  code: string;
  figures: number;
}

export interface PageState {
  id: string;
  provider: string;
  providerName: string;
  /** What the page is about, in the owner's words: their plan ("Google AI Pro") for a plan page, the provider's API for a console page. */
  about: string;
  kind: "plan" | "console";
  label: string;
  reads: PageRead[];
  /** Whether there is a plan or an account of the provider to read it for; a page with none is not visited. */
  applies: boolean;
  lastAt: string | null;
  code: string | null;
  held: boolean;
  /** Who read the page last: onebrowser's own code or Claude; null where it isn't known. */
  by: "code" | "claude" | null;
  heldWhy: string | null;
  /** When the owner's button may read it again. */
  nextReadNowAt: string | null;
}

export interface PageReaderDeps {
  store: Store;
  config: () => PaymentsConfig | null | undefined;
  seats: () => SeatsConfig | null;
  /** The browse queue's run; null when browse is not configured. */
  browse: (request: BrowseRequest) => Promise<BrowseOutcome> | null;
  /** True while a make runs: its browse leg holds the owner's Chrome. */
  makeRunning: () => boolean;
  /** The Claude driver's state (seats' driverState): a spent allowance or a signed-out driver cannot run a call. */
  driver: () => { ok: true } | { ok: false; why: "signed_out" | "allowance"; until?: string };
  /** The CLI's own failure text, read as a seat turn reads it (it sets the driver's state). */
  driverSaid?: (text: string) => unknown;
  /** Card D2 widened: where a plan's usage page's windows and extras are kept for the Subscriptions table (absent: they stay in the page readings only). */
  allowances?: { record: (row: PlanAllowanceRow) => void };
  /** The owner's plans, and the ids of the owner's pay-per-use accounts by provider. */
  subscriptions: () => readonly Pick<PaygSubscriptionRow, "id" | "provider" | "plan">[];
  accounts: () => Promise<readonly { id: string; provider: string }[]>;
  ledger: PaygReadings;
  record: (event: { level: EventLevel; type: string; msg: string }) => void;
  /** Card SO2: a visit this machine made ended with this code (`src/seats/chrome-lost.ts` reads it for the sign-outs of Chrome). */
  sawPage?: (pageId: string, code: string, at: number) => void;
  now?: () => Date;
  /** Card P4 (multi-node §14.3): why this node does not read pages now (`job-payments` is not held here); absent, it does. */
  blocked?: () => string | null;
  /** The wait before a page is read once more (tests give an instant one). */
  settle?: (ms: number) => Promise<void>;
  /**
   * Card N1: when hermes was last asked for or ran (ms), null if never. While it is in use, the Nous billing page is read after a turn
   * (at most every 20 minutes) and at least hourly, so the plan credit the gate rests on stays fresh. Absent: only the daily slot reads it.
   */
  hermesUsedAt?: () => number | null;
  /** The page read by onebrowser's own extension, with no AI model (src/payments/page-code.ts), behind `payments.pages_code`; and what is remembered of each page's agreement. */
  byCode?: (url: string) => Promise<CodeVisit> | null;
  trust?: PageTrust;
  /** Card NC1: this node's name (config `node`); absent or empty is "mini". A visit's state records it, and the wait after a signed-out visit applies only to a visit made by this node. */
  node?: () => string | null | undefined;
}


/** The page whose "split" reading the hermes gate rests on (card N1). */
export const PLAN_CREDIT_PAGE_ID = "nous:billing";

/**
 * The extension's own wording, read as a category only. `permission`: it asked, or wants, the user's allowance for the site (the user can
 * grant it). `blocked`: the site was refused outright (a policy, a block list, a page left to the user), nothing the user is asked. Where both read,
 * blocked wins: a refusal that says it holds "under any permission setting" mentions permission only to say none helps (claude.ai's Settings, card claude-pages-out).
 */
const PERMISSION_WORDS = /permission|not allowed|allow\b|approve|denied|needs your input/i;
const BLOCKED_WORDS = /block|policy|restricted|prohibited|not supported|cannot be accessed|left to the user|under any permission/i;

/**
 * One tool's word in a call's trail: its name, the scan's count for the scan, and for a result that failed one fixed word of ours for why
 * (`permission`, `blocked`, `timeout`, `error`), never the result's own text.
 */
export function callWord(tool: string, scanTag: string | null, failed: boolean, text: string): string {
  if (tool === "javascript_tool" && scanTag !== null) return `javascript_tool(${scanTag})`;
  if (!failed) return tool;
  const why = BLOCKED_WORDS.test(text) ? "blocked" : PERMISSION_WORDS.test(text) ? "permission" : /time ?out|timed out/i.test(text) ? "timeout" : "error";
  return `${tool}(${why})`;
}

/** Whether a visit's code holds the page: not visited again until the manager rules. */
const HOLDS: Record<string, string> = { key_on_page: "keys on the page", challenge: "a challenge" };

export class PageReader {
  readonly #deps: PageReaderDeps;
  #running = false;
  /** Local day of the slot each page was last tried for by the schedule. */
  readonly #tried = new Map<string, string>();

  constructor(deps: PageReaderDeps) {
    this.#deps = deps;
  }

  get busy(): boolean {
    return this.#running;
  }

  #now(): Date {
    return (this.#deps.now ?? (() => new Date()))();
  }

  /** Whether the extension reads account pages here at all. */
  #codeOn(): boolean {
    return this.#deps.config()?.pages_code === true && this.#deps.byCode !== undefined && this.#deps.trust !== undefined;
  }

  /** Whether the code reads this page alone: its figures were Claude's often enough. */
  #alone(id: string): boolean {
    return this.#codeOn() && this.#deps.trust!.sure(id);
  }

  /** Whether the page can be read now: by the code alone, or while Claude can run. */
  #able(id: string): boolean {
    return this.#alone(id) || this.#deps.driver().ok;
  }

  /** Card NC1: whether the page's last visit was this node's own and ended signed out (or sent elsewhere). A state another node's visit left, or one with no node, is not: only the node that visited waits. */
  #signedOutHere(pageId: string): boolean {
    const row = this.#deps.store.paygPageState(pageId);
    return !!row && signedOutCode(row.code) && row.node !== null && row.node === nodeLabel(this.#deps.node?.());
  }

  /** The pages with their state, the catalog's order. */
  async pages(): Promise<PageState[]> {
    const states = new Map(this.#deps.store.paygPageStates().map((s) => [s.pageId, s]));
    const subs = this.#deps.subscriptions();
    const accounts = await this.#deps.accounts();
    const now = this.#now().getTime();
    return allPages().map((page) => {
      const provider = pageProvider(page);
      const state: PaygPageStateRow | undefined = states.get(page.id);
      return {
        id: page.id,
        provider,
        providerName: providerName(provider),
        about: pageSubject(page, subs),
        kind: page.kind,
        label: page.label,
        reads: [...page.reads],
        applies: page.kind === "plan" ? subs.some((s) => s.provider === provider) : accounts.some((a) => sameProvider(a.provider, provider)),
        lastAt: state?.lastAt ?? null,
        code: state?.code ?? null,
        held: !!state?.heldAt,
        by: this.#deps.trust?.by(page.id) ?? null,
        heldWhy: state?.heldWhy ?? null,
        nextReadNowAt: state && now - Date.parse(state.lastAt) < READ_NOW_EVERY_MS ? new Date(Date.parse(state.lastAt) + READ_NOW_EVERY_MS).toISOString() : null,
      };
    });
  }

  /** Card PD1: whether `readNow` would not refuse this page as `not_listed`: only a non-empty `payments.pages` list excludes a page from the owner's button. */
  listed(id: string): boolean {
    const list = this.#deps.config()?.pages;
    return !(pagesListed(list) && !list.includes(id));
  }

  /** The manager's ruling on a held page: it may be visited again. */
  release(id: string): boolean {
    return this.#deps.store.releasePaygPage(id);
  }

  /** Why a read cannot start now; null when it can. */
  async refusal(id: string, opts: { manual: boolean }): Promise<PageRefusal | null> {
    const page = allPages().find((p) => p.id === id);
    if (!page) return "unknown_page";
    // Card NB1: a list says which pages this node opens; the button is no exception.
    const listed = this.#deps.config()?.pages;
    if (pagesListed(listed) && !listed.includes(id)) return "not_listed";
    if (this.#deps.blocked?.()) return "held_elsewhere";
    const state = (await this.pages()).find((p) => p.id === id)!;
    if (!state.applies) return "nothing_to_read";
    if (state.held) return "held";
    if (opts.manual && state.nextReadNowAt) return "paced";
    if (this.#running) return "reading";
    if (this.#deps.makeRunning()) return "make_running";
    if (!this.#able(id)) return "driver_waiting";
    return null;
  }

  /**
   * The owner's button: one page now, once an hour at most. Refused with its reason, else started: the visit runs on
   * (it takes up to a few minutes) and its outcome is the promise; the page's state and the events show it.
   */
  async readNow(id: string): Promise<{ refused: PageRefusal } | { started: Promise<PageOutcome | null> }> {
    const refused = await this.refusal(id, { manual: true });
    if (refused) return { refused };
    // The refusal looked at the store and the queue; between it and here another request may have begun.
    if (this.#running) return { refused: "reading" };
    this.#running = true;
    const page = allPages().find((p) => p.id === id)!;
    return {
      started: this.#read(page).finally(() => {
        this.#running = false;
      }),
    };
  }

  /**
   * Card N1: the Nous billing page, read while hermes is in use. Due when hermes ran (or was turned away) since the page was last tried
   * and 20 minutes have passed, or when the last good split reading is an hour old; never when hermes was not in use in the last day.
   * One visit per call, under the same conditions as the daily schedule.
   */
  async tickCredit(at: Date = this.#now()): Promise<void> {
    const used = this.#deps.hermesUsedAt?.() ?? null;
    if (used === null || at.getTime() - used > PLAN_CREDIT_IN_USE_MS) return;
    if (!pageAllowed(this.#deps.config()?.pages, PLAN_CREDIT_PAGE_ID) || this.#deps.blocked?.()) return;
    if (this.#running || this.#deps.makeRunning() || !this.#able(PLAN_CREDIT_PAGE_ID)) return;
    const page = allPages().find((p) => p.id === PLAN_CREDIT_PAGE_ID);
    if (!page) return;
    const state = (await this.pages()).find((p) => p.id === page.id);
    if (!state?.applies || state.held) return;
    const tried = state.lastAt === null ? 0 : Date.parse(state.lastAt);
    if (at.getTime() - tried < PLAN_CREDIT_READ_EVERY_MS) return;
    // Card NC1: a page that was signed out at its last visit waits six hours, hermes or no hermes; a later visit of any kind that read it ends the wait (its code is no longer signed_out).
    if (this.#signedOutHere(page.id) && at.getTime() - tried < PLAN_CREDIT_SIGNED_OUT_WAIT_MS) return;
    const good = this.#deps.store.latestPlanCredit(pageProvider(page));
    const goodAt = good ? Date.parse(good.at) : 0;
    const afterTurn = used > tried;
    if (!afterTurn && at.getTime() - goodAt < PLAN_CREDIT_HOURLY_MS) return;
    if (this.#running) return;
    this.#running = true;
    try {
      this.#deps.record({ level: "info", type: "payments.page", msg: `${page.id}: read for hermes's plan credit (${afterTurn ? "hermes ran or was asked for since the last visit" : "the hourly read while hermes is in use"})` });
      await this.#read(page).catch((error: Error) => this.#deps.record({ level: "warn", type: "payments.page", msg: `${page.id}: the visit broke (${error.name})` }));
    } finally {
      this.#running = false;
    }
  }

  /**
   * Card HC1 (23 December 2026): one reading of the Nous billing page, now, for a hermes turn that waits on it. Under the same conditions as every
   * read here (the pages switch on, this node the payments holder, no make, the driver ok, the page not held), and one at a time in the browse
   * queue: a read already running is waited for (at most `waitMs`), and if it was this page's, its reading is the answer. True when a reading
   * younger than the two-hour rule is in the store at the end; false otherwise (and nothing is retried: the turn is refused with today's words).
   */
  refreshCredit(waitMs = 60_000): Promise<boolean> {
    // Asks that overlap are one: the second gets the first's answer, so two turns never make two visits.
    this.#creditNow ??= this.#refreshCredit(waitMs).finally(() => {
      this.#creditNow = null;
    });
    return this.#creditNow;
  }

  #creditNow: Promise<boolean> | null = null;

  async #refreshCredit(waitMs: number): Promise<boolean> {
    const page = allPages().find((p) => p.id === PLAN_CREDIT_PAGE_ID);
    if (!page) return false;
    const fresh = (): boolean => {
      const last = this.#deps.store.latestPlanCredit(pageProvider(page));
      return last !== null && this.#now().getTime() - Date.parse(last.at) <= PLAN_CREDIT_FRESH_MS;
    };
    const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
    for (const end = Date.now() + waitMs; this.#running && Date.now() < end; ) await sleep(500);
    if (fresh()) return true;
    if (this.#running) return false;
    if (!pageAllowed(this.#deps.config()?.pages, PLAN_CREDIT_PAGE_ID) || this.#deps.blocked?.() || this.#deps.makeRunning() || !this.#able(PLAN_CREDIT_PAGE_ID)) return false;
    const state = (await this.pages()).find((p) => p.id === page.id);
    if (!state?.applies || state.held || this.#running) return false;
    // Card NC1: the turn is refused at once within ten minutes of a visit that found the page signed out; after that, one new try per turn.
    if (this.#signedOutHere(page.id) && state.lastAt !== null && this.#now().getTime() - Date.parse(state.lastAt) < PLAN_CREDIT_SIGNED_OUT_TURN_MS) return false;
    this.#running = true;
    try {
      this.#deps.record({ level: "info", type: "payments.page", msg: `${page.id}: read for a hermes turn waiting on its plan credit` });
      await this.#read(page).catch((error: Error) => this.#deps.record({ level: "warn", type: "payments.page", msg: `${page.id}: the visit broke (${error.name})` }));
    } finally {
      this.#running = false;
    }
    return fresh();
  }

  /** The daily slot: today's local slot instant, or null when the switch is off or there is no timezone. */
  #slot(at: Date): { day: string; at: number } | null {
    if (!pagesOn(this.#deps.config()?.pages)) return null;
    const zone = this.#deps.seats()?.timezone ?? ownZone();
    const day = dayIn(zone, at);
    const [y, m, d] = day.split("-").map(Number) as [number, number, number];
    const [h, min] = (this.#deps.config()?.pages_at ?? PAGES_AT).split(":").map(Number) as [number, number];
    return { day, at: zonedToUtc({ y, m, d, h, min }, zone) };
  }

  /** Card SO2: when the daily slot's window next ends after `at`, or null where this machine reads no page (the switch is off). */
  slotEndAfter(at: Date): number | null {
    const today = this.#slot(at);
    if (!today) return null;
    if (at.getTime() < today.at + PAGES_WINDOW_MS) return today.at + PAGES_WINDOW_MS;
    const tomorrow = this.#slot(new Date(at.getTime() + 24 * 3_600_000));
    return tomorrow ? tomorrow.at + PAGES_WINDOW_MS : null;
  }

  /** The pages due at `at`: within the window after today's slot, applicable, not held, not visited since the slot. */
  async due(at: Date): Promise<string[]> {
    const slot = this.#slot(at);
    if (!slot || at.getTime() < slot.at || at.getTime() >= slot.at + PAGES_WINDOW_MS) return [];
    return (await this.pages()).filter((p) => p.applies && !p.held && pageAllowed(this.#deps.config()?.pages, p.id) && this.#tried.get(p.id) !== slot.day && (p.lastAt === null || Date.parse(p.lastAt) < slot.at)).map((p) => p.id);
  }

  /** The schedule's minute: the due pages one after another when nothing stops them. */
  async tick(at: Date = this.#now()): Promise<void> {
    if (this.#running || this.#deps.blocked?.() || this.#deps.makeRunning()) return;
    const due = (await this.due(at)).filter((id) => this.#able(id));
    // A look awaited above: another read (card N1's) may have started in the meantime.
    if (!due.length || this.#running) return;
    const slot = this.#slot(at)!;
    this.#running = true;
    try {
      for (const id of due) {
        if (this.#deps.blocked?.() || this.#deps.makeRunning()) break;
        // Claude gone in the meantime: the pages the code reads alone go on.
        if (!this.#able(id)) continue;
        this.#tried.set(id, slot.day);
        await this.#read(allPages().find((p) => p.id === id)!).catch((error: Error) => this.#deps.record({ level: "warn", type: "payments.page", msg: `${id}: the visit broke (${error.name})` }));
      }
    } finally {
      this.#running = false;
    }
  }

  /**
   * One page read: a visit, and where the page states none of what it should (`not_on_page` behind a clean read) one wait and one more
   * visit, each behind its own scan (card D3c, step 4: a figure may arrive after the first read of a page that fills in late). Null when
   * browse is not configured.
   */
  async #read(page: PageSpec): Promise<PageOutcome | null> {
    let visit = await this.#look(page);
    if (!visit) return null;
    const first = visit;
    let steps = visit.steps;
    let ms = visit.ms;
    let calls = visit.calls;
    // Read again, once, behind a fresh scan: a page that stated none of its figures, or a balance or spend of exactly 0 where the last kept figure was above 0
    // (a page that fills in late shows a zero before its figures arrive).
    const none = visit.code === "not_on_page" && visit.readClean;
    const zero = !none && visit.code === "ok" && visit.reading !== null && (await this.#zeroAgainstHistory(page, visit.reading));
    if ((none || zero) && !this.#deps.blocked?.() && !this.#deps.makeRunning() && this.#able(page.id)) {
      await (this.#deps.settle ?? ((wait: number) => new Promise<void>((done) => setTimeout(done, wait))))(SETTLE_MS);
      const again = visit.by === "code" ? await this.#codeVisit(page) : await this.#visit(page);
      if (again) {
        steps += again.steps;
        ms += again.ms;
        calls = `${calls}; settled ${SETTLE_MS / 1000}s, read again${again.calls}`;
        // The second read stands where it read the page (or found it to be held, or signed out); a transient failure of the second leaves the first,
        // except that a zero it could not confirm is not kept at all.
        if (again.code === "ok" || again.code === "not_on_page" || again.code in HOLDS || again.code === "signed_out" || again.code === "withheld") visit = again;
        else if (zero) visit = { ...visit, code: "zero_unconfirmed", reading: null };
      } else if (zero) visit = { ...visit, code: "zero_unconfirmed", reading: null };
    } else if (zero) visit = { ...visit, code: "zero_unconfirmed", reading: null };
    // The two readings are compared only where the first one stands: a figure read before the page had filled in proves nothing.
    if (first.beside) calls = `${calls}${this.#besideClaude(page, first, visit === first)}`;
    const { code, reading, at } = visit;
    const kept = code === "ok" && reading ? this.#keep(page, reading, at) : 0;
    const hold = HOLDS[code] ?? null;
    this.#deps.store.notePaygPageVisit(page.id, at.toISOString(), code, hold, nodeLabel(this.#deps.node?.()));
    // A visit that did not read anything good is a row too for a plan page (a signed-out plan is a fact), with no figure.
    if (page.kind === "plan" && code !== "ok") this.#planRows(page, null, at, code);
    const level: EventLevel = code === "ok" || code === "not_on_page" ? "info" : "warn";
    this.#deps.record({
      level,
      type: "payments.page",
      msg: `${page.id}: ${code}${code === "ok" ? `; ${kept} figure${kept === 1 ? "" : "s"} kept` : ""}${hold ? "; the page is held" : ""}; ${steps} steps, ${ms} ms${this.#codeOn() ? `; read by ${visit.by === "code" ? "code" : "Claude"}` : ""}${calls}`,
    });
    this.#deps.sawPage?.(page.id, code, at.getTime());
    return { page: page.id, code, figures: kept };
  }

  /**
   * Whether a console page's reading says a balance or a spend of exactly 0 where an account of the provider last kept a figure above 0 from a page
   * (card D2 settle-first): a figure to be seen twice before it is kept.
   */
  async #zeroAgainstHistory(page: PageSpec, reading: PageReading): Promise<boolean> {
    if (page.kind !== "console") return false;
    const zeroBalance = reading.balanceUsd === 0;
    const zeroSpent = reading.spentUsd === 0;
    if (!zeroBalance && !zeroSpent) return false;
    const provider = pageProvider(page);
    for (const account of (await this.#deps.accounts()).filter((a) => sameProvider(a.provider, provider))) {
      const last = this.#deps.store.latestPaygReading(account.id, "page");
      if (!last?.ok) continue;
      if ((zeroBalance && (last.balanceUsd ?? 0) > 0) || (zeroSpent && (last.spentUsd ?? 0) > 0)) return true;
    }
    return false;
  }

  /** One visit, by whoever it falls to. While a page isn't the code's alone, the code looks first and Claude's visit is the one that counts; the two are compared. */
  async #look(page: PageSpec): Promise<Visit | null> {
    if (!this.#codeOn()) return this.#visit(page);
    const trust = this.#deps.trust!;
    const own = await this.#codeVisit(page);
    if (trust.sure(page.id)) {
      const doubt = own?.made ? trust.doubt(page.id, own.made) : own?.readClean ? "its figures don't hold together" : null;
      if (!doubt) {
        if (own) trust.read(page.id, "code", own.at, own.code === "ok" ? undefined : own.shape);
        return own;
      }
      trust.again(page.id, own!.at);
      this.#deps.record({ level: "info", type: "payments.page", msg: `${page.id}: Claude reads it beside the code again (${doubt})` });
    }
    // A key or a check on the page: Claude isn't sent there.
    if (own && own.code in HOLDS) return own;
    if (this.#deps.blocked?.() || this.#deps.makeRunning() || !this.#deps.driver().ok) {
      // Claude's half can't be done now: the page stays due, for when it can.
      this.#tried.delete(page.id);
      this.#deps.record({ level: "info", type: "payments.page", msg: `${page.id}: Claude couldn't read it beside the code just now; it stays due` });
      return null;
    }
    const theirs = await this.#visit(page);
    return theirs && { ...theirs, beside: own };
  }

  /** What the code made of the page beside Claude's reading, kept for the hand-over and said for the event. */
  #besideClaude(page: PageSpec, theirs: Visit, stands: boolean): string {
    const trust = this.#deps.trust!;
    const own = theirs.beside!;
    if (!stands || theirs.code === "zero_unconfirmed" || !own.reading || !own.made || !theirs.reading || !theirs.readClean || (theirs.code !== "ok" && theirs.code !== "not_on_page")) {
      trust.read(page.id, "claude", theirs.at);
      return `; the code: ${own.calls.replace(/^; /, "") || "not compared"}`;
    }
    const differs = theirs.code === "ok" ? differing(own.reading, theirs.reading) : ["Claude found no figure"];
    trust.compared(page.id, differs, own.made, own.shape ?? [], theirs.at);
    return differs.length ? `; the code differs in ${differs.join(", ")}` : `; the code's figures are the same${trust.sure(page.id) ? ", and it reads this page alone from now on" : ` (1 of ${AGREE})`}`;
  }

  /** One visit by onebrowser's own code: the page's text behind the key scan, and the figures it names for certain. Null where browse is not configured. */
  async #codeVisit(page: PageSpec): Promise<Visit | null> {
    const running = this.#deps.byCode!(page.url);
    if (!running) return null;
    const got = await running.catch((error: Error): CodeVisit => ({ code: "failed", why: `it broke (${error.name})`, ms: 0 }));
    const at = this.#now();
    const visit = { reading: null, at, readClean: false, trail: [], by: "code" as const, steps: 0, ms: got.ms };
    if (got.code !== "text") {
      return { ...visit, code: got.code === "absent" ? "chrome_absent" : got.code, calls: `; ${got.why}` };
    }
    const zone = this.#deps.seats()?.timezone ?? ownZone();
    const answer = figuresFrom(got.text, page, dayIn(zone, at));
    // Card w2-tinker: a labelled page's figures are those under its own headings.
    if (page.labelled) {
      const own = labelledFigures(got.text, page.labelled);
      const figures = "figures" in own ? own.figures : {};
      Object.assign(answer, { code: "figures" in own ? "ok" : "not_on_page", balanceUsd: figures.balance, dueUsd: figures.due });
    }
    const made = readingFrom(answer, page, { at, zone });
    const shape = shapeOf(got.text);
    if ("why" in made) return { ...visit, readClean: true, code: made.why, calls: "" };
    const held = heldIn(made.reading);
    return { ...visit, readClean: true, code: made.reading.code, reading: made.reading, shape, made: { held, unread: unreadIn(got.text, page, held) }, calls: "" };
  }

  /** One call on a page: its gate, its answer and its code; nothing is stored here. Null when browse is not configured. */
  async #visit(page: PageSpec): Promise<Visit | null> {
    const host = new URL(page.url).hostname;
    // The gate's state is this call's alone: the scan's answer, and whether the page has been read since it.
    let state: "scanning" | "clear" | "stop" | "unreadable" = "scanning";
    let withheld = false;
    let scanFailed = false;
    let scanFound = false;
    let readClean = false;
    // A labelled page's own text, for this call only: the figures are taken from it and nothing else of it is kept.
    let pageText = "";
    // Whether the scan answered, and whether opening the page failed: told apart from a read that was skipped (`not_opened`, `not_scanned`, `not_read`).
    let scanned = false;
    let openFailed = false;
    // The call's tool names in order, for the event (names and the scan's count only, never a page's words): "navigate, javascript_tool(keyscan=0), get_page_text, answer".
    const trail: string[] = [];
    let scanTag: string | null = null;
    const request: BrowseRequest = {
      prompt: pagePrompt(page),
      effort: PAGE_EFFORT,
      hosts: [host],
      maxSteps: PAGE_STEPS,
      timeoutMs: PAGE_TIMEOUT_MS,
      schema: PAGE_SCHEMA,
      // The prompt, the answer and the CLI's own failure text are this card's alone: the log line holds sizes and counts.
      private: true,
      disallow: PAGE_DISALLOW,
      rules: {
        snippets: {
          allowed: () => new Set([KEYSCAN]),
          named: () => [["keyscan", KEYSCAN]],
          onResult: (_code, text, failed) => {
            // The extension appends its own tab notes after a result: the scan's answer is what comes before them.
            const answer = answerOf(text);
            if (WITHHELD.test(answer.slice(0, 120))) {
              withheld = true;
              state = "unreadable";
              scanTag = "withheld";
              return;
            }
            const n = failed ? null : scanCount(answer);
            // Why a scan was unreadable, by one fixed word of ours (never its text): `threw` (the tool reported a failure), `mismatch` (it answered, but not the count alone).
            scanTag = n === null ? (failed ? "threw" : "mismatch") : `keyscan=${n}`;
            if (n !== null) scanned = true;
            if (n === null) {
              scanFailed = true;
              state = "unreadable";
            } else state = n === 0 ? "clear" : "stop";
            if (n !== null && n > 0) scanFound = true;
          },
        },
        gate: {
          tools: PAGE_TOOLS,
          reads: PAGE_READS,
          state: () => state,
          onResult: (tool, text, failed) => {
            trail.push(callWord(tool, scanTag, failed === true, text));
            if (failed === true && (tool === "navigate" || tool === "tabs_create_mcp")) openFailed = true;
            scanTag = null;
            // The page's text was read only under a clean scan (the gate refuses it otherwise); an answer of figures needs that read.
            if (tool === "get_page_text" && state === "clear") {
              readClean = true;
              if (page.labelled && failed !== true) pageText = text;
            }
            // A new address, or a read of the page, spends the clearance: what is read next must be scanned first.
            if ((tool === "navigate" || tool === "tabs_create_mcp" || tool === "get_page_text") && state === "clear") state = "scanning";
            if (tool === "get_page_text" && WITHHELD.test(text.trim().slice(0, 120))) withheld = true;
          },
        },
      },
    };
    const running = this.#deps.browse(request);
    if (!running) return null;
    const at = this.#now();
    const outcome = await running.catch((error: Error) => ({ ok: false, failure: `the call broke: ${error.name}`, answer: null, steps: 0, ms: 0 }) as unknown as BrowseOutcome);
    const found = scanFound;
    let code: string;
    let reading: PageReading | null = null;
    let unfound = "";
    if (found) code = "key_on_page";
    else if (withheld) code = "withheld";
    else if (scanFailed) code = "scan_failed";
    else if (!outcome.ok) code = this.#codeOfFailure(outcome);
    else {
      const made = readingFrom(outcome.answer, page, { at, zone: this.#deps.seats()?.timezone ?? ownZone() });
      if ("why" in made) code = made.why;
      else {
        reading = made.reading;
        // Card w2-tinker: a labelled page's figures are the daemon's own reading of its text, whatever the model gave.
        if (page.labelled && readClean && (reading.code === "ok" || reading.code === "not_on_page")) {
          const own = labelledFigures(pageText, page.labelled);
          const figures = "figures" in own ? own.figures : {};
          if ("missing" in own) unfound = `; not on the page: ${own.missing.map((h) => `"${h}"`).join(", ")}`;
          reading = { ...reading, code: "figures" in own ? "ok" : "not_on_page", balanceUsd: figures.balance ?? null, dueUsd: figures.due ?? null };
        }
        // An answer with no clean read of the page behind it: why there was none, in the order it would have gone wrong.
        code = (reading.code === "ok" || reading.code === "not_on_page") && !readClean ? (openFailed ? "not_opened" : !scanned ? "not_scanned" : "not_read") : reading.code;
      }
    }
    // What the call did, in the daemon's own words: the tools it used in order, the scan's count, and the rule that stopped it (a tool or snippet rule's words name tools only).
    const stopped = !outcome.ok && /^(?:tool|snippet): /.test(outcome.failure ?? "") ? `; stopped: ${(outcome.failure ?? "").replace(/\s+/g, " ").slice(0, 160)}` : "";
    // The one snippet rule refuses code that is not the scan's own, before it runs: no result comes back, so the trail names it here (`altered`).
    const refusedCode = !outcome.ok && /^snippet: /.test(outcome.failure ?? "") ? ["javascript_tool(altered)"] : [];
    const words = [...trail, ...refusedCode, ...(outcome.ok && outcome.answer !== null && outcome.answer !== undefined ? ["answer"] : [])];
    return { code, reading, at, readClean, trail: words, steps: outcome.steps, ms: outcome.ms, calls: `; calls: ${words.join(", ") || "none"}${stopped}${unfound}` };
  }

  /** A failed call's code: the driver's own refusal first (it sets the driver's state), a redirect off the page's host, then plain failure. */
  #codeOfFailure(outcome: BrowseOutcome): string {
    const failure = outcome.failure ?? "";
    const cli = typeof outcome.answer === "string" && /^(?:the call failed|claude exited)\b/.test(failure) ? outcome.answer : null;
    if (cli !== null && this.#deps.driverSaid?.(cli)) return "driver_waiting";
    if (/^host: /.test(failure)) return "redirected";
    if (/^device_absent: /.test(failure)) return "chrome_absent";
    if (/^tool: /.test(failure)) return "refused";
    if (/^snippet: /.test(failure)) return "scan_failed";
    return "failed";
  }

  /** Store what a good reading holds: a plan page's row, or each account's page reading; the count of figures kept. */
  #keep(page: PageSpec, reading: PageReading, at: Date): number {
    const figures = figuresIn(reading);
    if (page.kind === "plan") this.#planRows(page, reading, at, "ok");
    else {
      void this.#consoleRows(page, reading, at).catch((error: unknown) =>
        this.#deps.record({ level: "warn", type: "payments.page_rows_failed", msg: `${page.id}: what the page said could not be kept (${error instanceof Error ? error.name : "unknown"})` }),
      );
      // Card P3: a console page that also states when its plan renews (Nous's billing page) gives the plan its renewal date: a plan row with that date and no meter.
      if (page.reads.includes("renewal") && reading.renewsOn !== null) this.#planRows(page, reading, at, "ok");
    }
    return figures;
  }

  /** The plan a page's reading belongs to: the provider's only plan, or the one whose name the page gave; else none (the page alone). */
  #planFor(page: PageSpec, reading: PageReading | null): { id: string } | null {
    const provider = pageProvider(page);
    const subs = this.#deps.subscriptions().filter((s) => s.provider === provider);
    const named = reading?.plan ? subs.filter((s) => norm(s.plan).includes(norm(reading.plan!)) || norm(reading.plan!).includes(norm(s.plan))) : [];
    return subs.length === 1 ? subs[0]! : named.length === 1 ? named[0]! : null;
  }

  #planRows(page: PageSpec, reading: PageReading | null, at: Date, code: string): void {
    const sub = this.#planFor(page, reading);
    const row: PaygPlanReadingRow = { pageId: page.id, subscriptionId: sub?.id ?? null, at: at.toISOString(), plan: reading?.plan ?? null, renewsOn: reading?.renewsOn ?? null, usage: reading?.usage ?? null, ok: code === "ok", code };
    this.#deps.store.addPaygPlanReading(row);
    // Card D2 widened: the page's windows and extras are the plan's allowance too, as the program's report is (source page).
    if (code === "ok" && reading && sub && this.#deps.allowances && (reading.usage?.length || reading.extras)) {
      this.#deps.allowances.record({ subscriptionId: sub.id, at: at.toISOString(), source: "page", windows: (reading.usage ?? []).map((u) => ({ window: u.window, usedPercent: u.percent, resetsAt: u.resetsAt })), extras: reading.extras ?? {}, ok: true, code: "ok" });
    }
  }

  async #consoleRows(page: PageSpec, reading: PageReading, at: Date): Promise<void> {
    const provider = pageProvider(page);
    // Card N1: the division of the credit is the provider's, kept once, not once per key.
    if (reading.split) this.#deps.store.addPlanCreditReading({ provider, at: at.toISOString(), subscriptionUsd: reading.split.subscriptionUsd, topupUsd: reading.split.topupUsd, spentPeriodUsd: reading.split.spentPeriodUsd, grantedUsd: reading.split.grantedUsd ?? null });
    for (const account of (await this.#deps.accounts()).filter((a) => sameProvider(a.provider, provider))) {
      // A page that reads promotional credits states them whole, none included; a page that does not read them leaves the last stated ones standing.
      this.#deps.ledger.recordPage(account.id, { balanceUsd: reading.balanceUsd, spentUsd: reading.spentUsd, period: reading.period, ...(reading.dueUsd != null ? { note: `${reading.dueUsd < 0 ? "-" : ""}$${Math.abs(reading.dueUsd).toFixed(2)} due this month` } : {}), ...(page.reads.includes("promo") ? { promo: reading.promo ?? [] } : {}) }, at, page.id);
    }
  }

  /** The latest good plan reading of each subscription, and the 30-day history the overview's "unused" test reads. */
  planReadings(now: Date): { latest: Record<string, PaygPlanReadingRow>; thirtyDays: Record<string, { firstAt: string; maxPercent: number }> } {
    const since = new Date(now.getTime() - 40 * 86_400_000).toISOString();
    const month = new Date(now.getTime() - 30 * 86_400_000).toISOString();
    const latest: Record<string, PaygPlanReadingRow> = {};
    const thirtyDays: Record<string, { firstAt: string; maxPercent: number }> = {};
    const rows = this.#deps.store.paygPlanReadings({ since, okOnly: true });
    for (const r of rows) {
      if (!r.subscriptionId) continue;
      const mine = latest[r.subscriptionId];
      // Pages of one plan (Claude's billing and usage) each state what they state: the newest of each kind is kept, merged.
      latest[r.subscriptionId] = { ...(mine ?? r), ...r, plan: r.plan ?? mine?.plan ?? null, renewsOn: r.renewsOn ?? mine?.renewsOn ?? null, usage: r.usage ?? mine?.usage ?? null };
      if (!r.usage?.length) continue;
      const pct = Math.max(0, ...r.usage.map((m) => m.percent));
      const seen = thirtyDays[r.subscriptionId];
      thirtyDays[r.subscriptionId] = { firstAt: seen?.firstAt ?? r.at, maxPercent: Math.max(seen?.maxPercent ?? 0, r.at >= month ? pct : 0) };
    }
    return { latest, thirtyDays };
  }
}

const norm = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
