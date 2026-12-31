/*
 * The Payments page's dashboard, as data (card D3b): what the page draws from GET /api/payments/overview, with no DOM in it, so
 * the grouping is tested in node. Plain browser JavaScript, like redact.js. It makes words and numbers only; the page puts them in
 * by textContent. No daemon word reaches a reader: each reason code is mapped to a plain phrase here.
 */

/** The short phrase on the right of a line that is not connected. */
export const REASON_WORDS = {
  no_key: "no key on this machine",
  refused: "refused",
  unproven: "can't verify yet",
  untestable: "can't verify yet",
  no_reader: "can't read yet",
  no_cost_api: "no spend by key",
  stale: "reading is old",
  signed_out: "signed out",
  permission: "needs permission",
  held: "not read",
  not_read_yet: "not read yet",
  no_meter: "no usage meter",
};

/** Act items the cards already show on their own lines; the rest are listed by themselves. */
const ON_A_LINE = new Set(["refused", "no_credit", "low_runway", "near_limit", "signed_out", "permission"]);

/** Dollars to the cent. A negative amount has a minus sign (U+2212) before the dollar sign, as in "\u2212$0.05", never "$-0.05"; an amount that rounds to zero has none. */
export const money = (n) => `${Math.round(Number(n) * 100) < 0 ? "\u2212" : ""}$${Math.abs(Number(n)).toFixed(2)}`;

/** "just now", "12 min ago", "5 h ago", "3 days ago". */
export function ago(iso, now = Date.now()) {
  const ms = now - Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const min = Math.round(ms / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

/**
 * What a key's card says of its sealed copy (card P3), in plain words: `sealed for the paired service 5 min ago`, `not shared`, `waiting`,
 * `sealing is off`, or the failure's word. Empty for a key that is never sealed (the daemon's own `.env` key) or a state not known.
 */
export function sealedWords(sealed, now = Date.now()) {
  if (!sealed) return "";
  switch (sealed.state) {
    case "sealed":
      return `sealed for the paired service${sealed.at ? " " + ago(sealed.at, now) : ""}`;
    case "waiting":
      return "waiting to be sealed";
    case "failed":
      return `not sealed (${String(sealed.word || "failed").replace(/_/g, " ")})`;
    case "off":
      return "sealing is off";
    case "removing":
      return "not shared; the copy is being deleted";
    case "withdrawn":
      return "copy deleted: the key has been unusable for a day";
    case "no_key":
      return "no key on this machine; its sealed copy is left as it is";
    case "not_shared":
      return "not shared";
    default:
      return "";
  }
}

/**
 * Card PD1: what a key's card says of its sealed copy, only when something is wrong. A copy that is sealed, or a key that is not shared (the owner's choice), or the daemon's own
 * `.env` key, says nothing here: the answer is empty and the details have the rest (`sealedDetail`). Plain words, no age: how long ago it was sealed is no one's question.
 */
export function sealedProblem(sealed) {
  if (!sealed) return "";
  switch (sealed.state) {
    case "waiting":
      return "the paired service doesn't have this key yet";
    case "failed":
      return `the paired service doesn't have this key yet (sealing failed: ${String(sealed.word || "failed").replace(/_/g, " ")})`;
    case "off":
      return "the paired service doesn't have this key: sealing is off on this machine";
    case "withdrawn":
      return "the paired service's copy of this key was deleted because the key was unusable for a day";
    default:
      return "";
  }
}

/** Card PD1: the sealed copy in the details of a key's card, in plain words, with no age. Empty for a key that is never sealed. */
export function sealedDetail(sealed) {
  if (!sealed) return "";
  switch (sealed.state) {
    case "sealed":
      return "the paired service has an encrypted copy of this key and can use it";
    case "not_shared":
      return "not shared with the paired service";
    case "removing":
      return "not shared with the paired service; its copy is being deleted";
    case "no_key":
      return "no key on this machine; the paired service's copy is left as it is";
    default:
      return sealedProblem(sealed);
  }
}

/** The sentence beside the shared switch: a key once sealed to the cloud has been in the cloud (proposals/payments-profile.md section 8.2). */
export const REVOKE_SENTENCE = "A key once sealed to the cloud has been in the cloud. Turning this off stops new use and deletes the copy; to end it fully, revoke the key at the provider.";

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Dec 19" from "2026-12-19", or an empty string where it is not a date. */
function dayWords(day) {
  const m = /^[0-9]{4}-([0-9]{2})-([0-9]{2})$/.exec(day || "");
  return m && Number(m[1]) >= 1 && Number(m[1]) <= 12 ? MONTH_NAMES[Number(m[1]) - 1] + " " + Number(m[2]) : "";
}

/**
 * Card N1: "plan credit $28.40 left, top-up $4.25 untouched", from a billing page's division of the credit; empty where none is read.
 * Once the reading is over two hours old it says so, since hermes waits for a fresh one.
 */
export function planCreditWords(credit) {
  if (!credit) return "";
  return "plan credit " + money(credit.subscriptionUsd) + " left, top-up " + money(credit.topupUsd) + " untouched" + (credit.stale ? " (not read for over 2 hours)" : "");
}

/**
 * Promotional credit on a key's line (card D2 promo), in plain words: "$200 promotional credit, expires Dec 19", or "$150 of $200
 * promotional credit, expires Dec 19" once some is used. Whole dollars where the amount is whole; one phrase for each credit.
 */
export function promoWords(promo) {
  const dollars = (n) => (Number.isInteger(n) ? (n < 0 ? "\u2212" : "") + "$" + Math.abs(n) : money(n));
  return (promo || [])
    .map((c) => {
      const amount = c.remainingUsd < c.ofUsd ? dollars(c.remainingUsd) + " of " + dollars(c.ofUsd) : dollars(c.remainingUsd);
      const day = dayWords(c.expiresAt);
      return amount + " promotional credit" + (day ? ", expires " + day : "");
    })
    .join("; ");
}

/* ---------- card PD1: how old each figure is, and why one is not being brought up to date ---------- */

/** A key-read figure older than this is checked at once when the page is opened; one read from a provider's page, after `PAGE_REFRESH_MS`. */
export const KEY_REFRESH_MS = 10 * 60_000;
export const PAGE_REFRESH_MS = 60 * 60_000;
/** A figure is said to have an age only once it is older than this. */
export const AGE_SHOWN_MS = 60 * 60_000;

/** "5:31 am", in the viewer's own clock. */
function clockWords(d) {
  const h = d.getHours();
  return `${h % 12 === 0 ? 12 : h % 12}:${String(d.getMinutes()).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
}

/**
 * When a figure was last checked, once that is over an hour ago: "read at 5:31 am" the same day, "read 15 Dec" before. Empty while it is fresh, or where no time is known.
 * Local time of the viewer: the page is the owner's own.
 */
export function readAtWords(iso, now = Date.now()) {
  const t = Date.parse(iso || "");
  if (!Number.isFinite(t) || now - t <= AGE_SHOWN_MS) return "";
  const d = new Date(t);
  const today = new Date(now);
  const same = d.getFullYear() === today.getFullYear() && d.getMonth() === today.getMonth() && d.getDate() === today.getDate();
  return same ? `read at ${clockWords(d)}` : `read ${d.getDate()} ${MONTH_NAMES[d.getMonth()]}`;
}

/** Why a figure is not being brought up to date from this machine, in plain words; `name` is the provider's. Empty for a code not known. */
export function noRefreshWords(code, name) {
  switch (code) {
    case "signed_out":
      return `${name} is signed out in Chrome: sign in there to update`;
    case "permission":
      return `${name}'s page needs permission in the Claude extension: allow it there to update`;
    case "key_on_page":
      return `${name}'s page showed a key, so onebrowser stopped reading it`;
    case "challenge":
      return `${name}'s page showed a check, so onebrowser stopped reading it until you have looked`;
    case "held":
      return `${name}'s page is on hold, so this is not updating`;
    case "elsewhere":
      return `another machine reads ${name} now, so it is kept current there`;
    case "no_key":
      return `this machine has no key for ${name}; the machine that has it keeps this current`;
    case "not_listed":
      return `this machine is set not to read ${name}'s page`;
    case "no_page":
      return `onebrowser has no page to update ${name}'s figure from`;
    default:
      return "";
  }
}

/** "$18.30 used in the last 24 hours", where the last day stands well above the week's average; empty otherwise. */
export function jumpWords(item) {
  return item.usedLastDayUsd !== undefined ? `${money(item.usedLastDayUsd)} used in the last 24 hours` : "";
}

/**
 * Which figures to bring up to date now, from the overview: a key-read figure older than ten minutes is checked, a page-read one older than an hour has its page read
 * (one read for every key that page states). Nothing while the page is not visible, for a figure the overview says cannot be refreshed here (another holder, a signed-out, held
 * or unlisted page), or one tried within its own interval (`attempted`: id to the time tried). Pure: what is asked is then asked of the routes that keep their own pacing.
 */
export function refreshPlan(ov, { now = Date.now(), visible = true, attempted = new Map() } = {}) {
  const out = { checks: [], pages: [] };
  if (!visible) return out;
  const recent = (key, within) => now - (attempted.get(key) ?? -Infinity) < within;
  for (const item of ov.payg) {
    const r = item.refresh;
    if (!r) continue;
    if (r.how === "check") {
      const age = now - Date.parse(item.checkedAt || "");
      if (Number.isFinite(age) && age > KEY_REFRESH_MS && !recent(`check:${item.id}`, KEY_REFRESH_MS)) out.checks.push(item.id);
    }
    // A page is read when the figure it states is over an hour old: each page of a card has its own time (a card that shows figures from two pages reads both).
    if (r.how === "page") {
      for (const p of r.pages) {
        const age = now - Date.parse(p.checkedAt || "");
        if (Number.isFinite(age) && age > PAGE_REFRESH_MS && !recent(`page:${p.pageId}`, PAGE_REFRESH_MS) && !out.pages.includes(p.pageId)) out.pages.push(p.pageId);
      }
    }
  }
  return out;
}

/**
 * Card PD1: opening the page refreshes what is old. One refresher per page: `run` while one is going on returns that one (two calls make one run). Checks go first, one after the
 * other, then page reads, one after the other; each is asked of its own route (`check(accountId)`, `readPage(pageId)`, which resolves when the read ended and rejects when the route refused), so
 * their limits, holds and refusals stand. `visible()` is asked before each step: a page that is hidden stops. A refusal is not retried within the figure's own interval.
 * `onChange` is called when a figure starts or ends being read; `onDone` once after a run that asked for something, to fetch the figures again; `busy()` is the ids of the keys being read now (for "reading now…").
 */
export function createRefresher({ check, readPage, now = () => Date.now(), onChange = () => {}, onDone = () => {} }) {
  const attempted = new Map();
  const busy = new Set();
  let running = null;
  const work = async (plan, ov, visible) => {
    for (const id of plan.checks) {
      if (!visible()) return;
      attempted.set(`check:${id}`, now());
      busy.add(id);
      onChange();
      try {
        await check(id);
      } catch (error) {
        // The route's own pacing says wait: no more now, and it is asked again at the next opening.
        if (error && error.code === "paced") {
          attempted.delete(`check:${id}`);
          busy.delete(id);
          onChange();
          break;
        }
      }
      busy.delete(id);
      onChange();
    }
    for (const pageId of plan.pages) {
      if (!visible()) return;
      const ids = ov.payg.filter((i) => i.refresh && i.refresh.how === "page" && i.refresh.pages.some((p) => p.pageId === pageId)).map((i) => i.id);
      attempted.set(`page:${pageId}`, now());
      for (const id of ids) busy.add(id);
      onChange();
      try {
        await readPage(pageId);
      } catch {
        // refused (paced, held, reading, another holder): the reason is the route's, and the figure keeps saying how old it is
      }
      for (const id of ids) busy.delete(id);
      onChange();
    }
  };
  return {
    run(ov, visible = () => true) {
      if (running) return running;
      const plan = refreshPlan(ov, { now: now(), visible: visible(), attempted });
      // Nothing old: nothing is scheduled, and `onChange` is not called (the page draws from it, and would ask again without end).
      if (!plan.checks.length && !plan.pages.length) return Promise.resolve();
      // Set before the first step runs, so a draw that the first step causes finds this run and joins it.
      running = Promise.resolve()
        .then(() => work(plan, ov, visible))
        .finally(() => {
          running = null;
          onChange();
          // Once after a run that asked for anything, so the figures are fetched again.
          onDone();
        });
      return running;
    },
    busy: () => new Set(busy),
    get running() {
      return running !== null;
    },
  };
}

/** The status on a key's line, in plain words. */
function keyStatus(item) {
  const c = item.channel;
  if (c.connected) {
    if (item.balanceUsd !== undefined) return money(item.balanceUsd);
    if (item.spentMonthUsd !== undefined) return `${money(item.spentMonthUsd)} this month`;
    return "connected";
  }
  if (c.reason === "no_cost_api" && c.choice === "console") return "console next";
  if (c.reason === "no_cost_api" && c.choice === "export") return "export to set up";
  return REASON_WORDS[c.reason] || "not connected";
}

/**
 * The API keys section: one card per provider, each in one place only. `need`: a card with a line that is the owner's move (or that has
 * an act item: no credit, a short runway). `read`: a card with a line that is connected. `rest`: the others, as names.
 * `names`: provider id to display name.
 */
export function keyCards(ov, nameOf, now = Date.now()) {
  const alerts = new Map();
  for (const n of ov.needsYou) if (n.severity === "act" && n.accountId && (n.kind === "no_credit" || n.kind === "low_runway")) alerts.set(n.accountId, [...(alerts.get(n.accountId) || []), n.text]);
  const byProvider = new Map();
  for (const item of ov.payg) {
    const c = item.channel;
    const line = {
      id: item.id,
      label: item.label,
      connected: c.connected,
      status: keyStatus(item),
      move: c.move || null,
      reason: c.reason || null,
      fix: c.fix || null,
      // Card D3c: the one address where the owner's move is done; a link that opens in a new tab.
      href: c.href || null,
      choice: c.choice || null,
      // A key in the Keychain can be replaced or removed here; the daemon's own `.env` key only by hand.
      canChange: item.source === "keychain",
      // The owner has yet to choose what happens to a provider's spend (Google).
      choose: c.reason === "no_cost_api" && c.move === "you" && !c.choice,
      sub: item.runwayDays !== undefined ? `about ${item.runwayDays} ${item.runwayDays === 1 ? "day" : "days"} left` : item.spentTodayUsd !== undefined && item.spentTodayUsd > 0 ? "in use today" : "",
      // Card PD1: where the last 24 hours' use stands well above the week's average, it is said beside the runway, as use.
      jump: jumpWords(item),
      // Card PD1: how old the figure is once over an hour, and, where it cannot be brought up to date from here, why.
      age: readAtWords(item.checkedAt, now),
      why: item.noRefresh && readAtWords(item.checkedAt, now) ? noRefreshWords(item.noRefresh, nameOf(item.provider)) : "",
      refreshing: false,
      // Card PD1: `refresh` is what the page may ask for (a check, or a page's read); the page reads it, never a word.
      refresh: item.refresh || null,
      alerts: alerts.get(item.id) || [],
      // Card HG1: what the reading says besides a balance (credits, plan, spend cap), as the server wrote it; only on a connected line, since a refused key's last reading is old.
      note: c.connected ? item.note || "" : "",
      // Card D2 promo: promotional credit, beside the balance and never in it.
      promo: promoWords(item.promo),
      // Card N1: what the plan's own credit has left and the top-up beside it, where the billing page states both.
      planCredit: planCreditWords(item.planCredit),
      // Card PD1: only a problem shows on the card; the details hold the rest.
      sealed: item.source === "keychain" ? sealedProblem(item.sealed) : "",
      details: [item.source === "keychain" ? sealedDetail(item.sealed) : "", item.checkedAt ? `last checked ${checkedFull(item.checkedAt, now)}` : "", item.refresh ? (item.refresh.how === "check" ? "read with the key" : "read from the provider's page") : ""].filter(Boolean),
    };
    if (!byProvider.has(item.provider)) byProvider.set(item.provider, { provider: item.provider, name: nameOf(item.provider), pageUrl: item.pageUrl || null, lines: [] });
    byProvider.get(item.provider).lines.push(line);
  }
  const need = [];
  const read = [];
  const rest = [];
  for (const card of byProvider.values()) {
    const yours = card.lines.some((l) => l.move === "you" || l.alerts.length > 0);
    if (yours) {
      // Lines that are the owner's move first.
      card.lines.sort((a, b) => Number(b.move === "you" || b.alerts.length > 0) - Number(a.move === "you" || a.alerts.length > 0));
      need.push(card);
    } else if (card.lines.some((l) => l.connected)) read.push(card);
    else rest.push(card);
  }
  return { need, read, rest };
}

/** Card PD1: a time in full for the details: "5:31 am" the same day, "15 Dec, 5:31 am" before; empty where it is no time. */
function checkedFull(iso, now) {
  const t = Date.parse(iso || "");
  if (!Number.isFinite(t)) return "";
  const d = new Date(t);
  const today = new Date(now);
  const same = d.getFullYear() === today.getFullYear() && d.getMonth() === today.getMonth() && d.getDate() === today.getDate();
  return same ? clockWords(d) : `${d.getDate()} ${MONTH_NAMES[d.getMonth()]}, ${clockWords(d)}`;
}

/** Whether a window has started again by `now`: what was read of it is then of the one before. A bare day counts once it is over. */
export function resetPassed(resetsAt, now = Date.now()) {
  const t = Date.parse(resetsAt || "");
  return Number.isFinite(t) && t + (/^\d{4}-\d{2}-\d{2}$/.test(resetsAt) ? 86_400_000 : 0) <= now;
}

/** What a window's bar is drawn as: its name, percent used, how it reads at a glance. One that has started again since is grey and says so; what it is at now is not known. */
function windowRow(w, now) {
  const used = Math.max(0, Math.min(100, Math.round(w.usedPercent)));
  if (resetPassed(w.resetsAt, now)) return { name: w.window, used, words: `was ${used}% used`, resetsAt: null, tone: "old", sub: "reset since this was read" };
  return { name: w.window, used, words: `${used}% used`, resetsAt: w.resetsAt, tone: used >= 80 ? "warn" : "ok" };
}

/** A subscription's company: the catalog's name without the paid API in brackets ("Google", not "Google (Gemini API)"). */
export const companyOf = (name) => String(name).replace(/\s*\([^)]*\)\s*$/, "");

/** The extras line of a plan, as short phrases. */
function extrasOf(extras) {
  const out = [];
  if (extras.resetsBanked !== undefined) out.push(`${extras.resetsBanked} reset${extras.resetsBanked === 1 ? "" : "s"} banked`);
  if (extras.credits !== undefined) out.push(extras.creditsUnit === "usd" ? `${money(extras.credits)} credits` : `${Math.round(extras.credits)} credits`);
  if (extras.creditsOn !== undefined) out.push(`credits ${extras.creditsOn ? "on" : "off"}`);
  return out;
}

/**
 * The note under a plan's windows (card D3c): whose move it is, from the evidence the overview gives. The owner's move carries the address of the
 * next step; "onebrowser's to fix" only where the failure was onebrowser's own; a page read that states no meter says so.
 */
function planNote(c, a, out, now = Date.now(), verdict = false) {
  if (c.move === "you") return { tone: "warn", text: `your move · ${c.fix || "needs you"}`, ...(c.href ? { href: c.href } : {}) };
  if (c.move === "onebrowser") return { tone: "grey", text: `${c.fix || (c.reason === "stale" ? "allowance reading is old" : "allowance not read")} · onebrowser's to fix` };
  // Card P2: out only because the plan credit has not been read lately: say so, with the last figure and when it was read.
  if (out && out.waitingForRead) {
    const w = out.waitingForRead;
    const last = w.creditUsd !== undefined && w.at ? `plan credit ${money(w.creditUsd)} when last read (${ago(w.at, now)}); not read since, so` : "the billing page has not been read, so";
    return { tone: "grey", text: `${last} hermes waits for a read` };
  }
  // A plan with a verdict page (Nous) keeps this beside its monthly bar: the bar says what is spent, this says hermes will not run.
  if (out && (!a || verdict)) return { tone: "warn", text: `out of allowance${out.resetsAt ? " until " + out.resetsAt : ""}` };
  if (c.reason === "no_meter") return a ? null : { tone: "grey", text: "no usage meter on its page" };
  if (c.reason === "held") return { tone: "grey", text: c.fix || "its page is not read" };
  if (c.reason === "not_read_yet") return { tone: "grey", text: c.fix || "its account page has not been read yet" };
  if (!c.connected) return { tone: "grey", text: "allowance reading is old · onebrowser's to fix" };
  if (!a) return { tone: "grey", text: "not out of allowance · the windows are not read yet" };
  return null;
}

/** The Subscriptions table: one row per plan, the owner's move first, then connected, then the rest; the order given within each. */
export function planRows(ov, nameOf, now = Date.now()) {
  const rows = ov.plans.map((p, index) => {
    const c = p.channel;
    const a = p.allowance;
    const out = p.meters.find((m) => m.surface && m.state === "out");
    const note = planNote(c, a, out, now, Boolean(p.readPageId));
    // Card P3: a plan whose credit page states what was spent this period has its month as a bar: of what the plan gave, where that is known.
    const month = a && p.planCredit && p.planCredit.month && a.windows.some((w) => w.window === "monthly") ? p.planCredit : null;
    const monthSub = (w) => `${money(month.subscriptionUsd)}${month.month.ofUsd === null ? "" : ` of ${money(month.month.ofUsd)}`} left${dayWords(String(w.resetsAt || "").slice(0, 10)) ? ` \u00b7 resets ${dayWords(String(w.resetsAt).slice(0, 10))}` : ""}`;
    return {
      id: p.id,
      name: p.plan,
      provider: companyOf(nameOf(p.provider)),
      price: p.priceUsd === null ? "price not set" : `${money(p.priceUsd)}/${p.interval === "year" ? "yr" : "mo"}`,
      connected: c.connected,
      move: c.move || null,
      // A plan with several meters says it beside each.
      read: a && a.parts ? "" : a ? (a.stale ? `stale · read ${ago(a.at, now)}` : `read ${ago(a.at, now)}`) : c.connected && c.heardAt ? `heard ${ago(c.heardAt, now)}` : c.connected ? "in use" : "",
      stale: Boolean(a && a.stale && !a.parts),
      windows: a && !a.parts ? a.windows.map((w) => { const row = windowRow(w, now); return month && w.window === "monthly" && row.tone !== "old" ? { ...row, resetsAt: null, sub: monthSub(w) } : row; }) : [],
      // Google: the Gemini app's meter and Antigravity's, each with its own name and age.
      parts: a && a.parts ? a.parts.map((part) => ({ name: part.name, read: `${part.stale ? "stale \u00b7 " : ""}read ${ago(part.at, now)}`, stale: part.stale, windows: part.windows.map((w) => windowRow(w, now)) })) : [],
      extras: a ? extrasOf(a.extras) : [],
      note,
      // Card O1: the plan's program login, one plain line; `since` is the ISO time of the mark while it is out.
      // Card P1: the provider's own page for this tile, opened in a new tab; null where the catalog names none.
      pageUrl: p.pageUrl || null,
      // What the row's Refresh button reads: each source, with when it can go again where that is not now.
      refresh: (p.refresh || []).map((s) => ({ ...s, nextAt: s.nextAt && Date.parse(s.nextAt) > now ? s.nextAt : null })),
      // Card P1b: the page whose reading the tile's verdict rests on; null where there is none.
      readPageId: p.readPageId || null,
      readPageLabel: p.readPageLabel || null,
      // Card P3: under the monthly bar, where hermes stops, and the top-up apart from the plan.
      monthlyNote: month ? `hermes stops at ${money(month.floorUsd)} left; top-up credit ${money(month.topupUsd)}, which onebrowser never spends` : "",
      // Card P1c: the plan credit whenever there is a reading, fresh or stale; where hermes waits for a read, the note says it with the credit, so no second line.
      credit: p.planCredit && !month && !(out && out.waitingForRead) ? `plan credit ${money(p.planCredit.subscriptionUsd)}, read ${ago(p.planCredit.at, now)}` : "",
      program: p.program ? { text: p.program.signedOut ? "program: signed out" : "program: signed in", tone: p.program.signedOut ? "warn" : "grey", since: p.program.signedOut ? p.program.since || null : null } : null,
      index,
    };
  });
  const rank = (r) => (r.move === "you" || (r.program && r.program.tone === "warn") ? 0 : r.connected ? 1 : 2);
  return rows.sort((x, y) => rank(x) - rank(y) || x.index - y.index);
}

/** "Fallback order now": plan names in the order given by the overview, unread plans marked. Shown only. */
export function fallbackLine(ov) {
  const by = new Map(ov.plans.map((p) => [p.id, p]));
  return ov.top.fallbackOrder.map((id) => ({ id, name: by.get(id)?.plan ?? id, read: Boolean(by.get(id)?.allowance && by.get(id).allowance.windows.length) }));
}

/** The four figures (the unknown ones left out) and the strip under them. */
export function figures(ov, nameOf) {
  const t = ov.top;
  const cards = keyCards(ov, nameOf);
  const rows = planRows(ov, nameOf);
  const mine = [];
  for (const r of rows) if (r.move === "you") mine.push(r.name);
  for (const c of cards.need) for (const l of c.lines) if (l.move === "you" || l.alerts.length) mine.push(l.label);
  const free = ov.needsYou.filter((n) => n.severity === "act" && !ON_A_LINE.has(n.kind));
  for (const n of free) mine.push(n.kind === "challenge" ? "a check to look at" : n.kind === "program_signed_out" ? "a program to sign in" : "an item");
  const balances = ov.payg.filter((p) => p.balanceUsd !== undefined).length;
  const out = [{ key: "month", label: "This month", value: money(t.monthUsd), sub: `plans ${money(t.plansUsd)} + metered ${money(t.meteredUsd)}` }];
  if (t.headroom.of > 0 && t.headroom.read > 0) {
    const tight = t.headroom.tightest;
    out.push({ key: "headroom", label: "Plan headroom", value: `${t.headroom.read} of ${t.headroom.of} read`, sub: tight ? `tightest: ${by(ov, tight.subscriptionId)} ${tight.window}, ${tight.leftPercent}% left` : "" });
  } else if (t.headroom.of > 0) out.push({ key: "headroom", label: "Plan headroom", value: `0 of ${t.headroom.of} read`, sub: "" });
  if (balances > 0) out.push({ key: "prepaid", label: "Prepaid left", value: money(t.prepaidUsd), sub: `${balances} balance${balances === 1 ? "" : "s"}` });
  out.push({ key: "move", label: "Your move", value: String(mine.length), sub: mine.slice(0, 6).join(", ") + (mine.length > 6 ? `, and ${mine.length - 6} more` : ""), tone: mine.length ? "warn" : "ok" });
  return { figures: out, connected: `${t.connected.n} of ${t.connected.of} connected`, free, mine: mine.length };
}

function by(ov, id) {
  return ov.plans.find((p) => p.id === id)?.plan ?? id;
}

/** Items that need no card: a renewal close, a plan that goes unused, a page that shows keys. In grey, under the cards. */
export function notes(ov) {
  return ov.needsYou.filter((n) => n.severity === "info" && ["renewal_soon", "plan_unused", "key_on_page"].includes(n.kind)).map((n) => n.text);
}

/**
 * Card D3c: a text cut into plain pieces and addresses, so a notice or an answer that names where to go shows it as a link. Only `https://`
 * addresses count; a closing full stop, comma or bracket is not part of one.
 */
export function linkParts(text) {
  const out = [];
  let last = 0;
  for (const m of String(text).matchAll(/https:\/\/[^\s<>"']+/g)) {
    const href = m[0].replace(/[.,;:!?)\]]+$/, "");
    if (m.index > last) out.push({ text: text.slice(last, m.index) });
    out.push({ text: href, href });
    last = m.index + href.length;
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  return out;
}

/**
 * The banner after Replace key or Add key (card D3c follow-up): what the entry check said, in plain words. `check` is the daemon's
 * `{result, code, providerName, keysUrl, reading}`; no key is in it. Returns `{text, href?, tone}`; the page makes the link.
 */
export function keyOutcomeWords(check, fallback) {
  if (!check || typeof check !== "object") return { text: fallback, tone: "ok" };
  const who = check.providerName || "The provider";
  if (check.result === "accepted") return { text: `${who} accepted the new key${check.reading ? ", and its usage meters are read" : ""}.`, tone: "ok" };
  if (check.result === "accepted_no_credit") return { text: `${who} accepted the new key, but says no credit is left${check.reading ? " (its usage is read)" : ""}.`, tone: "bad" };
  if (check.result === "refused") return { text: `${who} refused the new key (${check.code || "unauthorized"}): open the provider's key page`, tone: "bad", ...(check.keysUrl ? { href: check.keysUrl } : {}) };
  if (check.code === "pending") return { text: "Stored; the check is still running, so its outcome is not known yet.", tone: "ok" };
  return { text: `Stored; the check could not run (${check.code || "unknown"}).`, tone: "ok" };
}

/** Card P1c: "m:ss" for the time a read has run. */
export function elapsedWords(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/** Card P1c: the button's words while a page is being read; `started` is the clock time of the press. */
export function readingWords(elapsedMs) {
  return `Reading\u2026 ${elapsedWords(elapsedMs)}`;
}

/** "again at 2:34 PM", in the browser's own time. */
export function againWords(iso) {
  return `again at ${new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}`;
}

/** What a press on Refresh costs, for the button's tooltip. */
export function refreshTitle(sources) {
  const words = { program: "asks its program on this computer", api: "asks the provider with your key", page: "reads its page in your Chrome (once an hour at most)", turn: "takes it from a one-word Claude question" };
  return `Read the usage now: ${sources.map((s) => words[s.how]).join(", and ")}`;
}

/**
 * What a row says under its figures after a press: nothing where it all came in (the figures and "read just now" say it). Each result is
 * `{name?, result: "read" | "current" | "wait" | "not", text, tone?, href?}`, `name` where the plan has more than one source.
 */
export function refreshLines(results) {
  // With one source the button itself says when it can go again.
  return results.filter((r) => r.text && (r.name || r.result !== "wait")).map((r) => ({ text: r.name ? `${r.name}: ${r.text}` : r.text.charAt(0).toUpperCase() + r.text.slice(1), tone: r.result === "not" ? "bad" : "", ...(r.href ? { href: r.href } : {}) }));
}

/** The one line after "Refresh all": what was refreshed, what was new enough already, and what was not, with why. `presses`: `{plan, results}`. */
export function refreshAllWords(presses) {
  const got = [];
  const current = [];
  const not = [];
  for (const { plan, results } of presses) {
    for (const r of results) {
      const who = r.name ? `${plan} (${r.name})` : plan;
      if (r.result === "read") got.push(who);
      else if (r.result === "current") current.push(who);
      else not.push(`${who}: ${r.short || r.text}`);
    }
  }
  const parts = [];
  if (got.length) parts.push(`Refreshed: ${got.join(", ")}`);
  if (current.length) parts.push(`Already current: ${current.join(", ")}`);
  if (not.length) parts.push(`Not refreshed: ${not.join("; ")}`);
  return parts.length ? `${parts.join(". ")}.` : "";
}

/**
 * Card P1c: why a page read that has ended brought no figures, in plain words. `at` is the clock time of the visit; `codeWords` the failure's words;
 * `fix` the overview's own item for that page (signed out, a site permission, a check), where one exists. Null where the page was read: `newer` says whether it gave the row anything.
 */
export function readOutcome({ code, at, newer, codeWords, fix }) {
  if (code === "ok") return newer ? null : { text: "read just now, but the page gave no usage figures" };
  const why = (codeWords && codeWords[code]) || code || "no answer";
  return { text: `could not read at ${at}: ${why}.${fix && fix.text ? ` ${fix.text}` : ""}`, short: why, ...(fix && fix.href ? { href: fix.href } : {}) };
}

/** Card P1c: said when three minutes pass and the page's state has not changed; the read may still land. */
export const READ_NO_RESULT = "No result yet; the row will update when it lands";

/* ---------- card P4: the fallback order for bloomwinnow ---------- */

/** The tag beside the section's name: whose order it is. */
export function schemeTag(scheme, now = Date.now()) {
  return scheme.set ? `set by you ${ago(scheme.setAt, now)}` : "not set by you \u00b7 the paired service's built-in order";
}

/** A plan's tightest window in words, from the overview's plan item. */
export function tightestWords(plan) {
  const windows = (plan && plan.allowance ? plan.allowance.windows : []).filter((w) => !resetPassed(w.resetsAt));
  if (!windows.length) return "allowance not read";
  const w = windows.reduce((x, y) => (y.usedPercent > x.usedPercent ? y : x));
  return `tightest: ${w.window} ${Math.round(w.usedPercent)}% used`;
}

/** A paid key's month in words; an unknown spend is said so, never shown as $0. */
export function monthWords(entry) {
  return entry.spentMonthUsd === null || entry.spentMonthUsd === undefined ? "this month's spend is not known" : `${money(entry.spentMonthUsd)} spent this month`;
}

/** The list with the item at `index` moved by `delta` places (up is -1); the same list where it cannot move. */
export function moved(list, index, delta) {
  const to = index + delta;
  if (index < 0 || index >= list.length || to < 0 || to >= list.length) return list;
  const out = list.slice();
  out.splice(to, 0, out.splice(index, 1)[0]);
  return out;
}

/** What the Save press sends: the plans in order as one tier, each paid key as its own tier with its month cap (empty text is no number). */
export function schemeBody(plans, paid, crowdMax) {
  return {
    tiers: [{ kind: "sub", plans }, ...paid.map((p) => ({ kind: "paid", entry: p.id, capPerMonthUsd: String(p.cap).trim() === "" ? null : Number(p.cap) }))],
    crowdMax: Number(crowdMax),
  };
}

/**
 * Card PC1: the messages not yet shown, each put into the log where it was said (by its `at`; of equal times, in the order they come), so a message taken in from the machine
 * that ran payments stands where it was said and not at the bottom. A message whose row number is not above `last` is already shown. Returns the highest row number seen
 * (`last` where nothing is new): the polling's `since` goes by row number, never by place. `make` builds a message's element.
 */
export function placeChatMessages(log, messages, last, make) {
  let seen = last;
  for (const m of messages) {
    if (m.id <= last) continue;
    seen = Math.max(seen, m.id);
    const item = make(m);
    item.dataset.at = m.at;
    const after = [...log.children].find((child) => (child.dataset.at || "") > m.at);
    log.insertBefore(item, after || null);
  }
  return seen;
}

/**
 * Card PC1: a message that could not be sent. The typed text goes back in the box and the answer's sentence stands beneath it; for `held_elsewhere` (payments runs on another
 * machine now) the holder's name follows as a link, where `link(url, words)` makes one (https only) and its page address is known; otherwise the name stands in the sentence.
 */
export function sendFailed(ui, text, error, link) {
  ui.box.value = text;
  ui.status.hidden = false;
  ui.status.textContent = error.message || "";
  ui.status.dataset.kind = "bad";
  if (error.code === "held_elsewhere" && error.holder && error.holder.url) {
    const made = link(error.holder.url, error.holder.node);
    if (made) ui.status.append(" ", made);
  }
}
