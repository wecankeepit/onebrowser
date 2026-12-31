/**
 * Card N1 (operator's ruling, 15 December 2026): hermes runs on Nous plan credit only. The legacy Plus plan grants a monthly amount of
 * "subscription credits"; the owner's own top-up is never spent by onebrowser. The Nous billing page states the two apart, and this
 * is the one place that turns the last such reading into whether hermes may run. Pure: a reading and a clock in, a verdict and its words out.
 */
import type { PlanCreditRow, Store } from "../store/index.ts";
import type { PlanSplit } from "./carried.ts";

export const PLAN_CREDIT_FLOOR_USD = 3;
/** A reading older than this is no reading: hermes waits for a fresh one. */
export const PLAN_CREDIT_FRESH_MS = 2 * 3_600_000;
/** The page is read after a hermes turn, but not oftener than this. */
export const PLAN_CREDIT_READ_EVERY_MS = 20 * 60_000;
/** While hermes is in use (a turn, or an ask turned away, within a day), the page is read at least this often. */
export const PLAN_CREDIT_HOURLY_MS = 60 * 60_000;
export const PLAN_CREDIT_IN_USE_MS = 24 * 3_600_000;
/**
 * Card NC1: after a visit that ended `signed_out` the page is not visited for hermes again for this long, whatever hermes does meanwhile: a signed-out
 * page says the same each time, and each visit is a tab in the owner's own Chrome. A good reading or the owner's button ends the wait at once.
 */
export const PLAN_CREDIT_SIGNED_OUT_WAIT_MS = 6 * 3_600_000;
/** Card NC1: a hermes turn that waits on the page does not start a visit within this long of one that ended `signed_out`; it is refused at once. */
export const PLAN_CREDIT_SIGNED_OUT_TURN_MS = 10 * 60_000;

export interface PlanCreditVerdict {
  /** True while hermes may not run. */
  out: boolean;
  /** Plain words for why, present while `out`, or while `readsFirst`. */
  note?: string;
  /**
   * Card HC1 (23 December 2026): the last figure is above the floor but older than two hours, and this node can read the page. Hermes is
   * offered (`out` false) and a turn on it waits for one fresh reading before it runs; it never runs on the old figure.
   */
  readsFirst?: true;
}

/** Card HC1: the words a turn waiting for its own reading is offered under. */
export const PLAN_CREDIT_READS_FIRST_NOTE = "reads its credit first, about 40 seconds";
/** Card HC1: the longest a turn waits for the one reading all waiting turns share. */
export const PLAN_CREDIT_WAIT_MS = 120_000;

const usd = (n: number): string => `$${n.toFixed(2)}`;

/** Whether hermes may run: the last split reading's plan credit, and how old it is. */
/** Card NC1: the name a node's visits are recorded under: its config `node`, "mini" for a daemon with none. */
export const nodeLabel = (node: string | null | undefined): string => (node ? node : "mini");
/** Card NC1: a visit that did not get past the sign-in: the page said so, or the visit was sent to another host (a sign-in), as the overview reads it. */
export const signedOutCode = (code: string | null | undefined): boolean => code === "signed_out" || code === "redirected";
/**
 * Card NC1: this machine's name where the page's last visit was this machine's own, ended signed out (or sent elsewhere) and is newer than the last good reading; else null. A state taken in from
 * another node names that node, and a row with no node (made before the column, or carried without one) is nobody's own: the wait and the wording are for visits this machine made itself.
 */
export function signedOutHere(visit: { code: string; lastAt: string; node: string | null } | null, good: { at: string } | null, node: string | null | undefined): string | null {
  return visit !== null && signedOutCode(visit.code) && visit.node !== null && visit.node === nodeLabel(node) && (!good || visit.lastAt > good.at) ? (node ?? "this machine") : null;
}

/** Card NC1: the words for a reading that is old because the page is signed out in the Chrome of this machine (`machine`: its node name, or "this machine"). */
export const planSignedOutWords = (machine: string): string => `hermes runs on Nous plan credit only, and the Nous page is signed out in the Chrome of ${machine}, so how much is left cannot be read`;

export function planCreditVerdict(last: Pick<PlanCreditRow, "at" | "subscriptionUsd"> | null, nowMs: number, options: { canRead?: boolean; signedOutIn?: string | null } = {}): PlanCreditVerdict {
  const at = last ? Date.parse(last.at) : Number.NaN;
  // Card HC1: an old figure that was above the floor, on a node that can read the page: offered, and read first. Never run on the old figure.
  if (options.canRead === true && last && Number.isFinite(at) && nowMs - at > PLAN_CREDIT_FRESH_MS && last.subscriptionUsd > PLAN_CREDIT_FLOOR_USD) {
    return { out: false, readsFirst: true, note: PLAN_CREDIT_READS_FIRST_NOTE };
  }
  if (!last || !Number.isFinite(at) || nowMs - at > PLAN_CREDIT_FRESH_MS) {
    // Card NC1: where the page's last visit found it signed out, that is the reason, in the machine's name.
    if (options.signedOutIn) return { out: true, note: planSignedOutWords(options.signedOutIn) };
    return { out: true, note: "hermes runs on Nous plan credit only, and the Nous billing page has not been read in the last 2 hours to say how much is left" };
  }
  if (last.subscriptionUsd <= PLAN_CREDIT_FLOOR_USD) {
    return { out: true, note: `hermes runs on Nous plan credit only, and ${usd(Math.max(0, last.subscriptionUsd))} of it is left (${usd(PLAN_CREDIT_FLOOR_USD)} or less); the top-up credit is never spent` };
  }
  return { out: false };
}

/** What a billing page's division of the credit says of the plan's own month. `ofUsd` null: the page did not say what the plan gave, and it can't be told. */
export interface PlanCreditMonth {
  ofUsd: number | null;
  usedPercent: number;
}

/**
 * The plan's month, from one reading. What was spent this period covers every credit of the account, the top-up too, so left + spent is what the plan gave only
 * while the plan's credit lasts: Nous draws on that first. In order: the page's own "provided this period"; left + spent while some is left; else
 * not known, with the plan's credit all used. Null where the reading says nothing of the month.
 */
export function planCreditMonth(credit: Pick<PlanCreditRow, "subscriptionUsd" | "spentPeriodUsd" | "grantedUsd">): PlanCreditMonth | null {
  const figure = (n: number | null | undefined): number | null => (n !== null && n !== undefined && Number.isFinite(n) && n >= 0 ? n : null);
  const left = Math.max(0, credit.subscriptionUsd);
  const spent = figure(credit.spentPeriodUsd);
  const granted = figure(credit.grantedUsd);
  if (granted === null && spent === null) return null;
  // More left than the plan gave this period (credit carried over): the whole is what is left, never "$30 of $22".
  const ofUsd = granted !== null ? Math.max(granted, left) : left > 0 ? Math.round((left + spent!) * 100) / 100 : null;
  if (ofUsd === null) return spent! > 0 ? { ofUsd, usedPercent: 100 } : null;
  if (ofUsd === 0) return null;
  return { ofUsd, usedPercent: Math.round((100 * (ofUsd - left)) / ofUsd) };
}

export type TakesPlanCredit = Pick<Store, "latestPlanCredit" | "addPlanCreditReading" | "paygPlanReadings">;

/** Shorter than any month: two readings this close before one renewal day are of the same period. */
const SAME_PERIOD_MS = 28 * 24 * 3_600_000;

/**
 * Another node's reading of the Nous page, put in this node's store; whether it was. An older one never replaces a newer, and of one visit only a copy that says
 * more is taken. One that doesn't say what the plan gave (an older version left it out) keeps what is known for the same period, the renewal day telling which.
 */
export function takePlanCredit(store: TakesPlanCredit, split: PlanSplit): boolean {
  const last = store.latestPlanCredit(split.plan);
  if (last && (split.at < last.at || (split.at === last.at && (split.granted === undefined || last.grantedUsd != null)))) return false;
  const renewsOn = store.paygPlanReadings({ pageId: "nous:billing", okOnly: true, limit: 10 }).findLast((r) => r.renewsOn !== null)?.renewsOn;
  const ends = renewsOn ? Date.parse(renewsOn) : Number.NaN;
  const inPeriod = (at: string): boolean => Date.parse(at) < ends && Date.parse(at) >= ends - SAME_PERIOD_MS;
  const known = last && inPeriod(last.at) && inPeriod(split.at) ? (last.grantedUsd ?? null) : null;
  store.addPlanCreditReading({ provider: split.plan, at: split.at, subscriptionUsd: split.planCredit, topupUsd: split.topUp, spentPeriodUsd: split.spent ?? null, grantedUsd: split.granted ?? known });
  return true;
}

/** The Payments row's words: "plan credit $28.40 left, top-up $4.25 untouched". */
export function planCreditWords(credit: Pick<PlanCreditRow, "subscriptionUsd" | "topupUsd">): string {
  return `plan credit ${usd(credit.subscriptionUsd)} left, top-up ${usd(credit.topupUsd)} untouched`;
}
