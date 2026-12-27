
import { pagesOf, type RawPage } from "./reader.ts";
import { scrubText } from "./probe.ts";

/** A control on the lending page: its label, where it sits, and its centre (null when it is not showing). */
export interface Control {
  label: string;
  /** `actions`: inside `<ia-book-actions>`; `reader`: inside the BookReader; `other`: anywhere else on the page (never clicked). */
  where: "actions" | "reader" | "other";
  x: number | null;
  y: number | null;
  disabled: boolean;
}

/** Every control that looks like part of lending, with the place it is in and its centre. Labels only: no account name, no address. */
export const LOAN_CONTROLS_SCRIPT = String.raw`(() => {
  const roots = [];
  const walk = (root) => {
    roots.push(root);
    for (const el of root.querySelectorAll("*")) if (el.shadowRoot) walk(el.shadowRoot);
  };
  walk(document);
  const all = roots.flatMap((root) => [...root.querySelectorAll("button,a,[role=button]")]);
  const label = (el) => (el.getAttribute("aria-label") || el.getAttribute("title") || el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 80);
  const chain = (el) => {
    const out = [];
    let node = el;
    for (let n = 0; node && n < 40; n += 1) {
      if (node.nodeType === 1) out.push([(node.localName || ""), node.id || ""]);
      node = node.parentNode && node.parentNode.host ? node.parentNode.host : node.parentNode;
    }
    return out;
  };
  const point = (el) => {
    const box = el.getBoundingClientRect();
    return box.width > 0 && box.height > 0 ? { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) } : { x: null, y: null };
  };
  const WORDS = /borrow|return|loan|hour|day|week|wait|renew|download|lcp|pdf|epub|adobe|\bapp\b|read|browse|lend/i;
  const where = (el) => {
    const c = chain(el);
    if (c.some(([tag]) => tag === "ia-book-actions")) return "actions";
    if (c.some(([tag, id]) => /^(ia-book.*|book-navigator|ia-menu-slider|ia-bookreader.*)$/.test(tag) || id === "BookReader")) return "reader";
    return "other";
  };
  return all
    .map((el) => ({ el, text: label(el) }))
    .filter(({ text }) => text !== "" && WORDS.test(text))
    .slice(0, 60)
    .map(({ el, text }) => ({ label: text, where: where(el), ...point(el), disabled: el.disabled === true || el.getAttribute("aria-disabled") === "true" }));
})()`;

/** The loan timer's structure while borrowed: tag, id and class of the elements that carry its words, and at most 40 characters of each one's text (live: "0:59 - 3518 0:59 minutes left"). */
export const LOAN_TIMER_SCRIPT = String.raw`(() => {
  const roots = [];
  const walk = (root) => {
    roots.push(root);
    for (const el of root.querySelectorAll("*")) if (el.shadowRoot) walk(el.shadowRoot);
  };
  walk(document);
  const inActions = (el) => {
    let node = el;
    for (let n = 0; node && n < 40; n += 1) {
      if (node.nodeType === 1 && node.localName === "ia-book-actions") return true;
      node = node.parentNode && node.parentNode.host ? node.parentNode.host : node.parentNode;
    }
    return false;
  };
  const found = roots.flatMap((root) => [...root.querySelectorAll("*")]).filter((el) => inActions(el) && /timer|countdown|expire|remaining|time-?left/i.test((el.localName || "") + " " + (el.id || "") + " " + String(el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className || "")));
  return found.slice(0, 3).map((el) => ({ tag: el.localName, id: (el.id || "").slice(0, 40), class: String(el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className || "").slice(0, 60), text: (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 40) }));
})()`;

/* ---------- what may be clicked ---------- */

// Anything that names another kind of loan, another step, or leaves the book. One list for the borrow side; the return side has its own allow-list.
const REFUSE: Array<[RegExp, string]> = [
  [/\b(14|fourteen)\b|\bdays?\b|\bweeks?\b/i, "14-day"],
  [/download|\blcp\b|\bpdf\b|\bepub\b|adobe|\bapp\b|acsm/i, "download"],
  [/wait ?list|join/i, "waitlist"],
  [/renew|\breturn\b|give back/i, "not a borrow"],
  [/read\s*(now|online|on)|browse/i, "reads on"],
  [/log\s*(in|out)|sign|donate|delete|remove|upload|share|flag|report|favorite|review/i, "other"],
];

export interface Verdict {
  allow: "choice" | "opener" | null;
  /** Why not, by name (`14-day`, `download`, `waitlist`, …), or what it is. */
  why: string;
}

/** What a label may be used for on the borrow side: the 1-hour choice, a bare "Borrow" that opens the group, or nothing. */
export function loanVerdict(label: string): Verdict {
  const text = label.replace(/\s+/g, " ").trim();
  if (text === "" || text.length > 80) return { allow: null, why: "empty or long" };
  for (const [pattern, why] of REFUSE) if (pattern.test(text)) return { allow: null, why };
  if (/\b(1|one)[ -]?hour\b/i.test(text)) return { allow: "choice", why: "1-hour" };
  if (/^borrow( this (book|item))?$/i.test(text)) return { allow: "opener", why: "borrow group" };
  return { allow: null, why: "not a 1-hour loan" };
}

/** The only labels a return may click: "Return", "Return now", "Return book" and the like; never "Return to search results" or any longer sentence. */
export function safeToReturn(label: string): boolean {
  return /^return( now| book| this book| it| the book| item| this item)?[.!]?$/i.test(label.replace(/\s+/g, " ").trim());
}

export type Pick = { action: "click"; kind: "choice" | "opener"; control: Control } | { action: "none" };

const clickable = (control: Control) => control.where === "actions" && control.x !== null && control.y !== null && !control.disabled;

/** The control to click to borrow: the 1-hour choice first; else a bare "Borrow" that opens the group (once); else none. */
export function pickBorrow(controls: readonly Control[], groupOpened: boolean): Pick {
  const usable = controls.filter(clickable);
  const choice = usable.find((c) => loanVerdict(c.label).allow === "choice");
  if (choice) return { action: "click", kind: "choice", control: choice };
  if (!groupOpened) {
    const opener = usable.find((c) => loanVerdict(c.label).allow === "opener");
    if (opener) return { action: "click", kind: "opener", control: opener };
  }
  return { action: "none" };
}

/** The labels the borrow side refused, by name, and why (those inside the actions only). */
export function refusedOf(controls: readonly Control[]): Array<{ label: string; why: string }> {
  return controls
    .filter((c) => c.where === "actions")
    .map((c) => ({ label: c.label, verdict: loanVerdict(c.label) }))
    .filter((c) => c.verdict.allow === null && c.verdict.why !== "not a 1-hour loan" && c.verdict.why !== "empty or long")
    .map((c) => ({ label: c.label, why: c.verdict.why }));
}

/** A return control that is showing and may be clicked: in the actions or the reader, with a label `safeToReturn` allows. */
export function returnControl(controls: readonly Control[]): Control | undefined {
  return controls.find((c) => c.where !== "other" && c.x !== null && c.y !== null && !c.disabled && safeToReturn(c.label));
}

const hasReturn = (controls: readonly Control[]) => controls.some((c) => c.where !== "other" && safeToReturn(c.label));
const hasBorrow = (controls: readonly Control[]) => controls.some((c) => c.where === "actions" && /^borrow\b|\bwait ?list\b|\bborrow\b/i.test(c.label) && !safeToReturn(c.label));

/* ---------- the loan, borrowed and returned ---------- */

export interface LoanDriver {
  /** The item's identifier, for the loud message. */
  item: string;
  controls(): Promise<Control[]>;
  /** One click at the control's point. `false`: nothing was clicked because the control is not reachable there (card AB1b4): not in the viewport, or another element at the point. */
  click(point: { x: number; y: number; label: string }): Promise<boolean | void>;
  sleep(ms: number): Promise<void>;
  /** The budget and the page allow another step (the home-archive stop is read; a 429 says no). Records the skip itself. */
  mayGo(step: string): boolean;
  /** The loan timer's structure, while borrowed. */
  timer(): Promise<unknown>;
  /** Load the item page again once (a navigation, counted by the daemon's watch), to read the labels after a return. */
  reload(): Promise<void>;
  /** Stderr. */
  warn(message: string): void;
  /**
   * Card AB1d2: asked before each round of a return (`round` counts from 0). `false` ends the return there, unconfirmed: at most one round may begin
   * while the Archive's stop is in force, whenever the stop began.
   */
  beginRound?(round: number): boolean | Promise<boolean>;
  /**
   * Card AB1d2: asked once a return control is found and before it is pressed, by a caller that must not return a loan it did not take (the sweep): is
   * the loan on the page ours? `not_ours` and `timer_unreadable` press nothing.
   */
  mayReturn?(): Promise<"ours" | "not_ours" | "timer_unreadable">;
}

export interface LoanRecord {
  outcome: "borrowed" | "not_borrowed" | "already_loaned" | "skipped" | "return_only" | "not_reachable";
  /** Names of the lending controls seen, with where they sit. */
  seen: Array<{ label: string; where: string }>;
  refused: Array<{ label: string; why: string }>;
  groupOpened: boolean;
  /** The labels clicked to borrow, in order. */
  clicked: string[];
  /** Set before the first click that could borrow: from here the return step looks for a loan. */
  mayHaveLoan: boolean;
  timer?: unknown;
  /** What the timer read, in seconds, once borrowed; null when it did not read. */
  timerSeconds?: number | null;
  /** Why no measuring was done though a loan was open: the loan was returned at once. */
  timerGate?: string;
  /** A loan was looked for again after a reload because the page had not shown it. */
  reloadedToLook?: boolean;
  returned: { needed: boolean; clicked?: string[]; confirmed?: boolean; how?: string; loud?: string; left?: "not_ours" | "timer_unreadable" };
  error?: string;
}

const BORROW_SETTLE_MS = 4_000;
/** After a loan-taking click: this many reads, this far apart, before a reload decides. */
const POLL_LOOKS = 6;
const POLL_MS = 4_000;
/** Longer than the Archive's own page update after a return (the live run of 23 December). */
const RETURN_SETTLE_MS = 10_000;
const RELOAD_SETTLE_MS = 8_000;
/** A 1-hour loan reads at most this many seconds on its timer; more, or none, is not the loan we meant. */
export const MAX_LOAN_SECONDS = 3_600;
/** At most this many rounds of read, press, reload before the return is called unconfirmed. */
const RETURN_ROUNDS = 3;

const message = (error: unknown) => String(error instanceof Error ? error.message : error).slice(0, 200);

async function readControls(driver: LoanDriver): Promise<Control[]> {
  const controls = await driver.controls();
  return Array.isArray(controls) ? controls : [];
}

/**
 * Borrow: the 1-hour choice, or a bare "Borrow" (which on some items takes the loan at once and on others opens the group of choices). **Either click
 * could take a loan**, so `mayHaveLoan` is set before it, the page is polled for a return control, and when nothing shows it is reloaded once and read
 * again before a loan is called absent: a label that shows before a reload proves nothing.
 */
export async function borrowStep(driver: LoanDriver, record: LoanRecord): Promise<void> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (!driver.mayGo("borrow")) {
      record.outcome = "skipped";
      return;
    }
    const controls = await readControls(driver);
    if (attempt === 0) {
      // A loan already open is not ours: say so, and neither borrow nor return.
      if (hasReturn(controls)) {
        record.seen = controls.slice(0, 30).map((c) => ({ label: c.label, where: c.where }));
        record.outcome = "already_loaned";
        return;
      }
    }
    for (const refused of refusedOf(controls)) if (!record.refused.some((r) => r.label === refused.label)) record.refused.push(refused);
    record.seen = controls.slice(0, 30).map((c) => ({ label: c.label, where: c.where }));
    const pick = pickBorrow(controls, record.groupOpened);
    if (pick.action === "none") {
      record.outcome = "not_borrowed";
      return;
    }
    const hadLoan = record.mayHaveLoan;
    record.mayHaveLoan = true;
    const done = await driver.click({ x: pick.control.x as number, y: pick.control.y as number, label: pick.control.label });
    if (done === false) {
      // Nothing was clicked, so no loan was taken by this click (one an earlier click may have taken stays to be returned).
      record.mayHaveLoan = hadLoan;
      record.outcome = "not_reachable";
      return;
    }
    record.clicked.push(pick.control.label);
    if (pick.kind === "opener") record.groupOpened = true;
    await driver.sleep(BORROW_SETTLE_MS);
    // Did the click start a loan, or open a group with a 1-hour choice in it?
    let choiceShowing = false;
    for (let look = 0; look < POLL_LOOKS; look += 1) {
      const after = await readControls(driver);
      if (hasReturn(after)) {
        record.outcome = "borrowed";
        return;
      }
      if (pick.kind === "opener" && pickBorrow(after, true).action === "click") {
        choiceShowing = true;
        break;
      }
      await driver.sleep(POLL_MS);
    }
    if (choiceShowing) continue;
    // Nothing showed: the page may not have updated itself. One reload, then read again.
    await driver.reload();
    await driver.sleep(RELOAD_SETTLE_MS);
    record.reloadedToLook = true;
    if (hasReturn(await readControls(driver))) {
      record.outcome = "borrowed";
      return;
    }
    record.outcome = "not_borrowed";
    return;
  }
  record.outcome = "not_borrowed";
}

/**
 * Return: by the return control, label-checked, and **confirmed only after a reload** (the borrow label back, no return control). A page shows "Borrow"
 * before a reload whether or not a loan is open, so a round is: read, press the return control if there is one, reload, read. Up to three rounds; if the
 * last read still does not say returned it says so loudly, with the item.
 */
export async function returnStep(driver: LoanDriver, record: LoanRecord, rounds: number = RETURN_ROUNDS): Promise<void> {
  if (!record.mayHaveLoan) {
    record.returned = { needed: false };
    return;
  }
  const clicked: string[] = [];
  const loud = (why: string) => {
    const text = `LOAN NOT CONFIRMED RETURNED: ${driver.item} (${why}). Return it by hand in the live view.`;
    record.returned = { needed: true, clicked, confirmed: false, loud: text };
    driver.warn(text);
  };
  try {
    let last = "no read";
    let unreachable = false;
    for (let round = 0; round < Math.max(1, rounds); round += 1) {
      if (driver.beginRound && !(await driver.beginRound(round))) {
        last = "the Archive's stop ended the return after the round it allows";
        break;
      }
      const before = await readControls(driver);
      const control = returnControl(before);
      if (control) {
        if (driver.mayReturn) {
          const verdict = await driver.mayReturn();
          if (verdict !== "ours") {
            record.returned = { needed: false, clicked, left: verdict, how: verdict === "not_ours" ? "the loan on the page is not the one this row took: left alone" : "the loan's timer could not be read, so nothing was pressed" };
            return;
          }
        }
        const done = await driver.click({ x: control.x as number, y: control.y as number, label: control.label });
        if (done === false) unreachable = true;
        else {
          clicked.push(control.label);
          await driver.sleep(RETURN_SETTLE_MS);
        }
      }
      await driver.reload();
      await driver.sleep(RELOAD_SETTLE_MS);
      const after = await readControls(driver);
      if (!hasReturn(after) && hasBorrow(after)) {
        record.returned = { needed: true, clicked, confirmed: true, how: `after a reload: no return control and the borrow label is back${clicked.length === 0 ? " (no return control was showing to press)" : ""}` };
        return;
      }
      last = hasReturn(after) ? `a return control is still showing after a reload${unreachable ? " (it was not reachable to press)" : ""}` : "no borrow label came back after a reload";
    }
    loud(last);
  } catch (error) {
    loud(`the return step failed: ${message(error)}`);
  }
}

/**
 * The seconds a loan timer reads, from what `LOAN_TIMER_SCRIPT` returned: the live page's "0:59 - 3518 0:59 minutes left" says 3518 seconds; a bare
 * "H:MM minutes left" is read as hours and minutes. `null` when none of it reads.
 */
export function timerSeconds(timer: unknown): number | null {
  const entries = Array.isArray(timer) ? timer : [];
  for (const entry of entries) {
    const text = entry && typeof entry === "object" ? String((entry as Record<string, unknown>)["text"] ?? "") : "";
    const exact = /(?:^|[\s-])(\d{2,5})\s+\d{1,2}:\d{2}\s+minutes?\s+left\b/i.exec(text);
    if (exact) return Number(exact[1]);
  }
  for (const entry of entries) {
    const text = entry && typeof entry === "object" ? String((entry as Record<string, unknown>)["text"] ?? "") : "";
    const clock = /\b(\d{1,2}):(\d{2})\s+minutes?\s+left\b/i.exec(text);
    if (clock) return Number(clock[1]) * 3_600 + Number(clock[2]) * 60;
  }
  return null;
}

/**
 * Borrow, run `body` while borrowed, and return, in that order, the return in a `finally`: it runs after a body that throws, a stop of the budget, a
 * 429 (the body sees these through `mayGo` and ends itself) and a borrow step that throws after its click. Never throws.
 */
export async function withLoan(driver: LoanDriver, body: (record: LoanRecord) => Promise<void>, onRecord?: (record: LoanRecord) => void): Promise<LoanRecord> {
  const record: LoanRecord = { outcome: "not_borrowed", seen: [], refused: [], groupOpened: false, clicked: [], mayHaveLoan: false, returned: { needed: false } };
  onRecord?.(record);
  try {
    await borrowStep(driver, record);
    if (record.outcome === "borrowed") {
      record.timer = await driver.timer().catch((error) => ({ unread: message(error) }));
      const seconds = timerSeconds(record.timer);
      record.timerSeconds = seconds;
      // A loan that is not the hour we asked for (no timer to read, or more than an hour on it) gets no measuring: it is returned at once.
      if (seconds === null || seconds > MAX_LOAN_SECONDS) record.timerGate = seconds === null ? "the timer could not be read" : `the timer reads ${seconds} s, over ${MAX_LOAN_SECONDS}`;
      else await body(record);
    }
  } catch (error) {
    record.error = message(error);
  } finally {
    await returnStep(driver, record);
  }
  return record;
}

/** The words each page's text layer holds, as counts only: no text. */
export function pageCounts(raws: readonly RawPage[] | null | undefined): Array<{ leaf: number | null; words: number }> {
  return pagesOf(Array.isArray(raws) ? raws : []).map((page) => ({ leaf: page.leaf, words: page.words }));
}

/** What the loan section of the probe's record keeps: structure and labels, scrubbed. */
export function scrubRecord<T>(value: T): T {
  return JSON.parse(scrubText(JSON.stringify(value))) as T;
}

export async function returnOnly(driver: LoanDriver): Promise<LoanRecord> {
  const record: LoanRecord = { outcome: "return_only", seen: [], refused: [], groupOpened: false, clicked: [], mayHaveLoan: true, returned: { needed: true } };
  try {
    record.seen = (await readControls(driver)).slice(0, 30).map((c) => ({ label: c.label, where: c.where }));
  } catch (error) {
    record.error = message(error);
  }
  await returnStep(driver, record);
  return record;
}
