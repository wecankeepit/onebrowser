/**
 * An account page's figures from its text, by code and no AI model (src/payments/page-code.ts reads the page). It gives an answer of the same shape Claude's
 * is asked for (PAGE_SCHEMA in pages.ts), which `readingFrom` then checks and keeps by the same rules.
 *
 * The one principle: a figure is taken only where the page's words name it and leave no choice. Two different amounts under one label, a percent without
 * "used" or "left", a spend with no period: none of these is a figure, and the page then counts as one the code can't read. The labels are the common ones of
 * such pages; whether they fit a page is shown by its figures agreeing with Claude's (`agreement`), not assumed.
 *
 * `shapeOf` says how a page is built without saying what it says: money words as they stand, every other word "w", every number "9".
 */
import type { PageSpec } from "./providers.ts";
import type { PageReading } from "./pages.ts";

/** An amount; "1.2K" is 1,200. One run into other letters, or in words ("$1.2 million"), is none. */
const MONEY = /(-\s?)?(?:US)?\$\s?(-\s?)?(\d[\d,]*(?:\.\d+)?)([KMB])?(?![.,]?\w)(?!\s?(?:thousand|million|billion)\b)/gi;
const TIMES: Readonly<Record<string, number>> = { k: 1e3, m: 1e6, b: 1e9 };
const MONTHS = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
const NAMES = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
/** Lines that hold a money word and are no figure of the account: offers, settings, buttons. */
const NOT_A_FIGURE = /\b(?:auto[- ]?(?:reload|recharge|top)|add|buy|minimum|threshold|alert|when|if|below|limit|upgrade|switch|get|try|compare|up to|per)\b/i;

const BALANCE = /^(?:(?:current|your|account|api|prepaid|total|available|remaining)\s+)*(?:credits?\s+)?balance\b|^(?:remaining|available|prepaid)\s+(?:api\s+)?credits?\b|^credits?\s+(?:remaining|available|left)\b/i;
const SPENT = /^(?:total|current|this month(?:['’]s)?|month(?:ly|[- ]to[- ]date)?|your)?\s*(?:api\s+)?(?:spend(?:ing)?|spent|cost|costs|charges|usage cost)\b|^(?:this month|month[- ]to[- ]date|spent this month)\b/i;
const MONTHLY = new RegExp(`\\b(?:this month|month[- ]to[- ]date|monthly|current month|mtd|(?:${MONTHS})\\s+\\d{4}|(?:${MONTHS})\\s+1\\s*[-–—])`, "i");
const RENEWS = /\b(?:renews?|renewal|next (?:billing|payment|charge|invoice)|billing date|billed (?:again )?on|will be charged)\b/i;
const RESETS = /\bresets?\b/i;

/** The plans' names as their own pages write them. */
const PLANS: Readonly<Record<string, RegExp>> = {
  openai: /\bChatGPT (?:Free|Go|Plus|Pro|Business|Team|Enterprise)\b/gi,
  google: /\bGoogle (?:AI|One) (?:Plus|Pro|Ultra|Premium|Standard|Basic)\b/gi,
  nous: /\b(?:Nous )?(?:Free|Plus|Pro|Max|Ultra)\b(?: \(Legacy\))?/gi,
  opencode: /\bOpenCode (?:Go|Zen|Pro)\b/gi,
};

const linesOf = (text: string): string[] => text.split(/[\n\t]+/).map((l) => l.replace(/[\s\u00a0]+/g, " ").trim()).filter(Boolean);
const amounts = (line: string): number[] =>
  [...line.matchAll(MONEY)].map((m) => Math.round(Number(m[3]!.replace(/,/g, "")) * (TIMES[m[4]?.toLowerCase() ?? ""] ?? 1) * (m[1] || m[2] ? -100 : 100)) / 100);
const one = <T>(list: readonly T[]): T | null => {
  const all = [...new Set(list)];
  return all.length === 1 ? all[0]! : null;
};

/** The one amount that stands with a label: on its line, on one of the two after it, or, as cards write it, alone on the line before. Null where there is none or a choice. */
function amountWith(lines: readonly string[], label: RegExp): { usd: number; at: number } | null {
  const found: { usd: number; at: number }[] = [];
  for (const [i, line] of lines.entries()) {
    const m = label.exec(line);
    if (!m || line.length > 80 || NOT_A_FIGURE.test(line.slice(0, m.index) + line.slice(m.index + m[0].length))) continue;
    const own = amounts(line.slice(m.index + m[0].length));
    const next = lines.slice(i + 1, i + 3);
    const stop = next.findIndex((l) => BALANCE.test(l) || SPENT.test(l) || NOT_A_FIGURE.test(l));
    const after = own.length ? own : (next.slice(0, stop < 0 ? 2 : stop).map(amounts).find((a) => a.length) ?? []);
    // In a list of names each with its amount below, the amount above belongs to the name above it.
    const taken = after.length > 0 && /^[\p{L} '’&-]{3,40}$/u.test(lines[i - 2] ?? "");
    const alone = own.length || taken || i === 0 || lines[i - 1]!.replace(MONEY, "").trim() !== "" ? [] : amounts(lines[i - 1]!);
    // An amount on either side: which of them the label names can't be told.
    if (after.length && alone.length) return null;
    const all = [...after, ...alone];
    if (all.length > 1) return null;
    if (all.length) found.push({ usd: all[0]!, at: i });
  }
  return one(found.map((f) => f.usd)) === null ? null : found[0]!;
}

/** A day as the page writes it, as YYYY-MM-DD; one without a year is the next such day from `today`. */
export function dayFrom(text: string, today: string): string | null {
  const iso = /\b(20\d\d-\d\d-\d\d)\b/.exec(text);
  if (iso) return iso[1]!;
  const named = new RegExp(`\\b(${MONTHS})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(20\\d\\d))?\\b|\\b(\\d{1,2})\\s+(${MONTHS})\\.?(?:,?\\s+(20\\d\\d))?\\b`, "i").exec(text);
  const slashed = /\b(\d{1,2})\/(\d{1,2})\/(20\d\d)\b/.exec(text);
  const month = named ? NAMES.indexOf((named[1] ?? named[5])!.slice(0, 3).toLowerCase()) + 1 : slashed ? Number(slashed[1]) : 0;
  const day = Number(named ? (named[2] ?? named[4]) : slashed?.[2]);
  const year = named ? (named[3] ?? named[6]) : slashed?.[3];
  if (month < 1 || month > 12 || !(day >= 1 && day <= 31)) return null;
  const of = (y: number) => `${y}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  if (year) return of(Number(year));
  const now = Number(today.slice(0, 4));
  return of(now) >= today ? of(now) : of(now + 1);
}

interface Meter {
  window: string;
  percent: number;
  basis: "used" | "left";
  resets?: string;
}

/** The meters: each percent with its own word for used or left, its name from the lines above, its reset from those below. */
function metersIn(lines: readonly string[]): Meter[] {
  const at = lines.flatMap((l, i) => (/^[^%]*\b\d{1,3}(?:\.\d+)?\s?%[^%]*$/.test(l) ? [i] : []));
  const meters: Meter[] = [];
  for (const [n, i] of at.entries()) {
    const line = lines[i]!;
    const percent = Number(/(\d{1,3}(?:\.\d+)?)\s?%/.exec(line)![1]);
    const words = /%/.test(line) && /\b(?:used|consumed|left|remaining)\b/i.test(line) ? line : (lines[i + 1] ?? "").length < 24 ? (lines[i + 1] ?? "") : "";
    const used = /\b(?:used|consumed)\b/i.test(words);
    const left = /\b(?:left|remaining)\b/i.test(words);
    if (used === left) continue;
    const before = line.slice(0, line.search(/\d{1,3}(?:\.\d+)?\s?%/)).replace(/[:·•-]\s*$/, "").trim();
    const above = lines.slice(Math.max(n ? at[n - 1]! + 1 : 0, i - 3), i).filter((l) => !RESETS.test(l) && l.length <= 40);
    const window = [before, ...above.reverse()].find((l) => /\b(?:limit|usage|session|week(?:ly)?|hours?|dai?ly?|month(?:ly)?|rolling)\b/i.test(l));
    if (!window) continue;
    // The reset stands with the meter: below it, before the next one's; or, on some pages, between its name and its bar.
    const around = [line, ...lines.slice(i + 1, Math.min(at[n + 1] ?? lines.length, i + 4)), ...above];
    const resets = around.map((l) => /\bresets?\b.*$/i.exec(l)?.[0]).find(Boolean);
    meters.push({ window: window.replace(/[:]\s*$/, "").slice(0, 40), percent, basis: used ? "used" : "left", ...(resets && resets.length <= 60 ? { resets } : {}) });
  }
  return meters;
}

/** The page's figures as an answer for `readingFrom`; `code` is `not_on_page` where the text names none for certain. */
export function figuresFrom(text: string, page: Pick<PageSpec, "id" | "reads" | "labelled">, today: string): Record<string, unknown> {
  const lines = linesOf(text);
  const reads = new Set(page.reads);
  const out: Record<string, unknown> = {};
  if (reads.has("plan")) {
    const names = lines.filter((l) => l.length <= 80 && !NOT_A_FIGURE.test(l)).flatMap((l) => [...l.matchAll(PLANS[page.id.split(":")[0]!] ?? /$^/g)].map((m) => m[0]));
    const plan = one(names.map((n) => n.toLowerCase()));
    if (plan) out["plan"] = names.find((n) => n.toLowerCase() === plan);
  }
  if (reads.has("renewal")) {
    const days = lines.flatMap((l, i) => (RENEWS.test(l) && l.length <= 120 ? [dayFrom(l.slice(l.search(RENEWS)), today) ?? dayFrom(lines[i + 1] ?? "", today)] : [])).filter((d) => d !== null);
    const day = one(days);
    if (day) out["renewsOn"] = day;
  }
  if (reads.has("usage")) {
    const usage = metersIn(lines);
    // The same meter drawn twice is one; one name with two percents is none.
    const names = [...new Set(usage.map((m) => m.window.toLowerCase()))];
    const each = names.map((name) => usage.filter((m) => m.window.toLowerCase() === name)).filter((same) => one(same.map((m) => `${m.percent}${m.basis}`)) !== null).map((same) => same[0]!);
    if (each.length) out["usage"] = each.slice(0, 6);
  }
  if (reads.has("extras")) {
    const extras: Record<string, unknown> = {};
    const banked = one(lines.flatMap((l) => /\b(\d{1,3}) (?:usage )?(?:limit )?resets? available\b/i.exec(l)?.[1] ?? []));
    if (banked !== null) extras["resetsBanked"] = Number(banked);
    const on = one(lines.flatMap((l, i) => (/^(?:extra usage|usage credits)\b/i.test(l) ? [(/\b(on|off)\b/i.exec(l) ?? /^(on|off)$/i.exec(lines[i + 1] ?? ""))?.[1]?.toLowerCase()] : [])).filter((w) => w !== undefined));
    if (on !== null) extras["creditsOn"] = on === "on";
    const credits = one(lines.flatMap((l, i) => {
      const own = /^([\d,]+) credits?(?: (?:left|remaining|available))?$/i.exec(l);
      const beside = /^(?:remaining |available )?credits?(?: remaining| balance| left)?$/i.test(l) ? /^([\d,]+)$/.exec(lines[i + 1] ?? "") : null;
      return own?.[1] ?? beside?.[1] ?? [];
    }));
    if (credits !== null) Object.assign(extras, { credits: Number(credits.replace(/,/g, "")), creditsUnit: "credits" });
    if (Object.keys(extras).length) out["extras"] = extras;
  }
  const promo = reads.has("promo")
    ? lines.flatMap((l, i) => {
        const both = /\$([\d,]+(?:\.\d+)?)(?: remaining| left)? (?:of|\/) \$([\d,]+(?:\.\d+)?)(?![.,]?\w)/i.exec(l);
        if (!both) return [];
        const name = l.slice(0, both.index).replace(/[:·•-]\s*$/, "").trim() || (lines[i - 1] ?? "");
        const expires = [l, lines[i + 1] ?? "", lines[i + 2] ?? ""].find((x) => /\bexpir/i.test(x));
        const day = expires ? dayFrom(expires.slice(expires.search(/\bexpir/i)), today) : null;
        return [{ name: name.slice(0, 60), remainingUsd: Number(both[1]!.replace(/,/g, "")), ofUsd: Number(both[2]!.replace(/,/g, "")), ...(day ? { expiresAt: day } : {}) }];
      })
    : [];
  if (promo.length) out["promo"] = promo.slice(0, 4);
  if (reads.has("balance")) {
    const balance = amountWith(lines, BALANCE);
    if (balance) out["balanceUsd"] = balance.usd;
  }
  if (reads.has("spent")) {
    const spent = amountWith(lines, SPENT);
    // The period is the page's own word, on the label's line or beside it; without one the figure isn't kept.
    if (spent && MONTHLY.test(lines.slice(Math.max(0, spent.at - 3), spent.at + 4).join(" | "))) Object.assign(out, { spentUsd: spent.usd, period: "month" });
  }
  if (reads.has("split")) {
    const part = (label: RegExp) => amountWith(lines, label)?.usd;
    // "$30.00 provided this period": the amount stands before its words, on one line.
    const granted = one(lines.filter((l) => l.length <= 80 && /\$\s?[\d.,]+\s+provided this period\b/i.test(l)).flatMap(amounts));
    const split = { subscriptionUsd: part(/^subscription credits?\b/i), topupUsd: part(/^top[- ]?up credits?\b/i), spentPeriodUsd: part(/^spent this period\b/i), ...(granted !== null ? { grantedUsd: granted } : {}) };
    if (split.subscriptionUsd !== undefined && split.topupUsd !== undefined) out["split"] = split;
  }
  return { code: Object.keys(out).length ? "ok" : "not_on_page", ...out };
}

/** What a reading holds, by the names of the page's `reads`. */
export const heldIn = (r: PageReading): string[] =>
  Object.entries({ plan: r.plan, renewal: r.renewsOn, usage: r.usage, extras: r.extras, promo: r.promo, balance: r.balanceUsd, spent: r.spentUsd, split: r.split })
    .filter(([, v]) => v != null && !(Array.isArray(v) && !v.length))
    .map(([name]) => name);

/** Words that speak of a figure, wherever they stand: with none read, the page may state it in a way the code doesn't know. */
const SPEAKS: Readonly<Record<string, RegExp>> = {
  plan: /\bplan\b/i,
  renewal: RENEWS,
  usage: /\d\s?%/,
  extras: /\b(?:extra usage|usage credits?|resets? available)\b/i,
  promo: /\b(?:promo\w*|free credits?|credit grants?|expir\w*)\b/i,
  balance: /\bbalance\b/i,
  spent: /\b(?:spen[dt]|spending|charges)\b/i,
  split: /\btop[- ]?up credits?\b/i,
};
/** Of what the page should state, what its words speak of and the code found no figure for. */
export const unreadIn = (text: string, page: Pick<PageSpec, "reads">, held: readonly string[]): string[] => page.reads.filter((name) => !held.includes(name) && SPEAKS[name]?.test(text));

const near = (a: number, b: number): boolean => Math.abs(a - b) <= Math.max(0.05, 0.02 * Math.max(Math.abs(a), Math.abs(b)));
const norm = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const SPANS = ["hour", "session", "current", "week", "day", "month", "rolling"];
const span = (window: string): string => SPANS.find((w) => window.toLowerCase().includes(w)) ?? norm(window);

/** The figures in which two readings of one page, minutes apart, are not the same, by name; none is what lets the code read the page alone. */
export function differing(code: PageReading, claude: PageReading): string[] {
  const out: string[] = [];
  const compare = <T>(name: string, a: T | null | undefined, b: T | null | undefined, same: (a: T, b: T) => boolean) => {
    if ((a ?? null) === null && (b ?? null) === null) return;
    if (a == null || b == null) out.push(`${name} (${a == null ? "the code found none" : "only the code found it"})`);
    else if (!same(a, b)) out.push(name);
  };
  compare("plan", code.plan, claude.plan, (a, b) => norm(a).includes(norm(b)) || norm(b).includes(norm(a)));
  compare("renewal", code.renewsOn, claude.renewsOn, (a, b) => a === b);
  compare("usage", code.usage, claude.usage, (a, b) => {
    const close = (x: string | null, y: string | null) => (x === null || y === null ? x === y : Math.abs(Date.parse(x) - Date.parse(y)) <= 15 * 60_000);
    return a.length === b.length && a.every((m) => b.some((o) => span(m.window) === span(o.window) && Math.abs(m.percent - o.percent) <= 3 && close(m.resetsAt, o.resetsAt)));
  });
  compare("extras", code.extras, claude.extras, (a, b) => a.resetsBanked === b.resetsBanked && a.creditsOn === b.creditsOn && a.creditsUnit === b.creditsUnit && near(a.credits ?? 0, b.credits ?? 0));
  compare("promo", code.promo, claude.promo, (a, b) => a.length === b.length && a.every((p) => b.some((o) => near(p.remainingUsd, o.remainingUsd) && near(p.ofUsd, o.ofUsd) && p.expiresAt === o.expiresAt)));
  compare("balance", code.balanceUsd, claude.balanceUsd, near);
  compare("due", code.dueUsd, claude.dueUsd, near);
  compare("spent", code.spentUsd, claude.spentUsd, (a, b) => near(a, b) && code.period === claude.period);
  compare("split", code.split, claude.split, (a, b) => near(a.subscriptionUsd, b.subscriptionUsd) && near(a.topupUsd, b.topupUsd) && near(a.spentPeriodUsd ?? 0, b.spentPeriodUsd ?? 0) && near(a.grantedUsd ?? 0, b.grantedUsd ?? 0));
  return out;
}

/** The only words a page's shape may hold as they stand. */
const SAID = new Set(
  ("balance credit credits remaining available left used usage limit limits spend spent provided spending cost costs total current month monthly this week weekly day daily hour hours session rolling resets reset renews renewal renew next billing billed payment date due period plan subscription top up auto reload extra on off free plus pro max ultra go legacy api promo promotional expires expired expiry grant grants of to and in the your you at is per no none paid prepaid account overview history add buy upgrade cancel manage change " +
    "january february march april may june july august september october november december jan feb mar apr jun jul aug sep sept oct nov dec mon tue wed thu fri sat sun monday tuesday wednesday thursday friday saturday sunday am pm today tomorrow chatgpt google one ai nous opencode").split(" "),
);
/** How the page is built, for writing its labels here later: at most 80 lines around its amounts, percents and money words, no word but the list's and no number. */
export function shapeOf(text: string): string[] {
  const lines = linesOf(text);
  const about = (l: string) => /[$%]/.test(l) || BALANCE.test(l) || SPENT.test(l) || RENEWS.test(l) || RESETS.test(l) || /\b(?:credits?|plan|usage|extra)\b/i.test(l);
  const keep = lines.map((_, i) => lines.slice(Math.max(0, i - 1), i + 2).some(about));
  const shape = (l: string) =>
    (l.slice(0, 200).match(/\p{L}+|\d[\d.,]*|[$%:/()+\-–—·•]/gu) ?? []).map((t) => (/^\d/.test(t) ? "9" : /^\p{L}/u.test(t) ? (SAID.has(t.toLowerCase()) ? t.toLowerCase() : "w") : t)).join(" ").replace(/\bw(?: w)+\b/g, "w+").slice(0, 100);
  return lines.filter((_, i) => keep[i]).map(shape).filter(Boolean).slice(0, 80);
}
