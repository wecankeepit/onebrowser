/** Types for `payments-view.js`, plain browser JavaScript (see its header). Kept to what the page and the tests use. */
import type { Overview, NeedsYou } from "../payments/overview.ts";
import type { PlanRefreshSource } from "../payments/plan-refresh.ts";

export const REASON_WORDS: Readonly<Record<string, string>>;
export function ago(iso: string, now?: number): string;
export function sealedWords(sealed: { state: string; at: string | null; word: string | null } | undefined, now?: number): string;
export const REVOKE_SENTENCE: string;
export function sealedProblem(sealed: { state: string; at: string | null; word: string | null } | undefined): string;
export function sealedDetail(sealed: { state: string; at: string | null; word: string | null } | undefined): string;
export const KEY_REFRESH_MS: number;
export const PAGE_REFRESH_MS: number;
export const AGE_SHOWN_MS: number;
export function readAtWords(iso: string | undefined, now?: number): string;
export function noRefreshWords(code: string, name: string): string;
export function jumpWords(item: { usedLastDayUsd?: number }): string;
export function refreshPlan(ov: Overview, opts?: { now?: number; visible?: boolean; attempted?: Map<string, number> }): { checks: string[]; pages: string[] };
export function createRefresher(deps: {
  check: (accountId: string) => Promise<unknown>;
  readPage: (pageId: string) => Promise<unknown>;
  now?: () => number;
  onChange?: () => void;
  onDone?: () => void;
}): { run: (ov: Overview, visible?: () => boolean) => Promise<void>; busy: () => Set<string>; readonly running: boolean };

export interface KeyLine {
  id: string;
  label: string;
  connected: boolean;
  status: string;
  move: "you" | "onebrowser" | null;
  reason: string | null;
  fix: string | null;
  /** Card D3c: the address of the owner's next step, or null. */
  href: string | null;
  choice: "console" | "export" | null;
  canChange: boolean;
  choose: boolean;
  sub: string;
  alerts: string[];
  /** Card D2 promo: "$200 promotional credit, expires Dec 19", or empty where there is none. */
  promo: string;
  /** Card N1: "plan credit $28.40 left, top-up $4.25 untouched", or empty where the billing page's division is not read. */
  planCredit: string;
  note: string;
  /** Card P3 and PD1: what is wrong with the sealed copy, in words; empty while all is well (the details say the rest). */
  sealed: string;
  /** Card PD1: "$18.30 used in the last 24 hours" where the last day stands well above the week's average; empty otherwise. */
  jump: string;
  /** Card PD1: "read at 5:31 am" or "read 15 Dec" once the figure is over an hour old; empty while fresh. */
  age: string;
  /** Card PD1: why an old figure is not being brought up to date from this machine; empty otherwise. */
  why: string;
  refreshing: boolean;
  /** Card PD1: what the page may ask for to refresh it: a check, or a page's read. */
  refresh: { how: "check" } | { how: "page"; pages: { pageId: string; checkedAt: string }[] } | null;
  /** Card PD1: the lines under "details": the sealed copy, when it was last checked, and where the figure is read from. */
  details: string[];
}
export interface KeyCard {
  provider: string;
  name: string;
  /** Card P1: the provider's own page for this tile (its console balance page, else its key page), opened in a new tab; null where none. */
  pageUrl: string | null;
  lines: KeyLine[];
}
export function keyCards(ov: Overview, nameOf: (id: string) => string, now?: number): { need: KeyCard[]; read: KeyCard[]; rest: KeyCard[] };

export interface WindowRow {
  name: string;
  used: number;
  /** "1% used", or "was 1% used" where the window has started again since. */
  words: string;
  resetsAt: string | null;
  tone: "ok" | "warn" | "old";
  /** Card P3: "$23.10 of $30.00 left · resets Dec 20", under the monthly bar; or "reset since this was read". */
  sub?: string;
}

export interface RefreshResult {
  name?: string;
  result: "read" | "current" | "wait" | "not";
  text: string;
  /** Shorter words for the line after "Refresh all". */
  short?: string;
  href?: string;
}

export interface PlanRow {
  id: string;
  name: string;
  provider: string;
  price: string;
  /** Card P1: the provider's own page for this tile (usage, else plan), opened in a new tab; null where the catalog names none. */
  pageUrl: string | null;
  /** Card P1b: the page the tile's verdict is read from. Null where none. */
  readPageId: string | null;
  /** Card P1c: that page's name ("Nous billing"). */
  readPageLabel: string | null;
  /** Card P1c: "plan credit $19.60, read 2 min ago" whenever a reading exists and hermes is not waiting for a read; empty otherwise. */
  credit: string;
  /** Card P3: "hermes stops at $3.00 left; top-up credit $4.25, which onebrowser never spends" under the monthly bar; empty where there is no bar. */
  monthlyNote: string;
  connected: boolean;
  move: "you" | "onebrowser" | null;
  read: string;
  stale: boolean;
  windows: WindowRow[];
  /** A plan with several meters (Google): each under its name, with its own age; `windows` is then empty. */
  parts: { name: string; read: string; stale: boolean; windows: WindowRow[] }[];
  /** What the row's Refresh button reads; empty where nothing here can. `nextAt` only while it is ahead. */
  refresh: PlanRefreshSource[];
  extras: string[];
  note: { tone: "warn" | "grey"; text: string; href?: string } | null;
  /** Card O1: "program: signed in" or "program: signed out" (with `since`, ISO, while out); null for a plan with no program surface. */
  program: { text: string; tone: "warn" | "grey"; since: string | null } | null;
  index: number;
}
export function planRows(ov: Overview, nameOf: (id: string) => string, now?: number): PlanRow[];
export function fallbackLine(ov: Overview): { id: string; name: string; read: boolean }[];
export function figures(ov: Overview, nameOf: (id: string) => string): { figures: { key: string; label: string; value: string; sub: string; tone?: "warn" | "ok" }[]; connected: string; free: NeedsYou[]; mine: number };
export function notes(ov: Overview): string[];
export function linkParts(text: string): { text: string; href?: string }[];
export function keyOutcomeWords(check: unknown, fallback: string): { text: string; tone: "ok" | "bad"; href?: string };
/** Dollars to the cent; a negative amount reads "−$0.05" (U+2212 before the dollar sign). */
export function money(n: number | string): string;
export function planCreditWords(credit: { subscriptionUsd: number; topupUsd: number; stale?: boolean } | undefined): string;
export function promoWords(promo: { name: string; remainingUsd: number; ofUsd: number; expiresAt: string | null }[] | undefined): string;
export function elapsedWords(ms: number): string;
export function readingWords(elapsedMs: number): string;
export function readOutcome(input: { code: string | null; at: string; newer: boolean; codeWords?: Record<string, string>; fix?: { text: string; href?: string } | null }): { text: string; short?: string; href?: string } | null;
export function resetPassed(resetsAt: string | null | undefined, now?: number): boolean;
export function companyOf(name: string): string;
export function againWords(iso: string): string;
export function refreshTitle(sources: PlanRefreshSource[]): string;
export function refreshLines(results: RefreshResult[]): { text: string; tone: string; href?: string }[];
export function refreshAllWords(presses: { plan: string; results: RefreshResult[] }[]): string;
export const READ_NO_RESULT: string;

export function schemeTag(scheme: { set: boolean; setAt: string | null }, now?: number): string;
export function tightestWords(plan: { allowance?: { windows: { window: string; usedPercent: number; resetsAt?: string | null }[] } } | undefined): string;
export function monthWords(entry: { spentMonthUsd: number | null | undefined }): string;
export function moved<T>(list: T[], index: number, delta: number): T[];
export function schemeBody(plans: string[], paid: { id: string; cap: string | number }[], crowdMax: string | number): { tiers: unknown[]; crowdMax: number };

export function placeChatMessages(log: Element, messages: { id: number; at: string }[], last: number, make: (m: any) => HTMLElement): number;
export function sendFailed(
  ui: { box: { value: string }; status: HTMLElement },
  text: string,
  error: { message?: string; code?: string; holder?: { node: string; url: string | null } | null },
  link: (url: string, words: string) => Node | null,
): void;
