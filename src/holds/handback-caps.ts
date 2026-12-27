import { BUDGET_SLACK_MS, MAX_RUN_MAX_S, RUN_STOP_AFTER_MS } from "../home-archive/job.ts";
import { VIDEO_DEFAULT_DEADLINE_MS } from "../consumers/abcd/video.ts";
import { HANDBACK_WAIT_MS } from "./manager.ts";
import { ABCD_VIDEO } from "./state.ts";
import { HOME_ARCHIVE } from "../home-archive/index.ts";
import { JOB_PREFIX } from "./jobs.ts";
import { SEAT_IDENTITY } from "./seats-reading-job.ts";
import { PUT_BACK_TIMEOUT_MS, READING_TIMEOUT_MS } from "../seats/read.ts";
import { SEAT_SITES, type SeatSite } from "../seats/catalog.ts";

const TWO_MINUTES = 2 * 60_000;
export const VIDEO_HANDBACK_CAP_MS = VIDEO_DEFAULT_DEADLINE_MS + BUDGET_SLACK_MS + TWO_MINUTES;
export const ARCHIVE_JOB_HANDBACK_CAP_MS = MAX_RUN_MAX_S * 1000 + RUN_STOP_AFTER_MS + BUDGET_SLACK_MS + TWO_MINUTES;
export const PAGE_JOB_HANDBACK_CAP_MS = 45 * 60_000;
export const PAYMENTS_JOB_HANDBACK_CAP_MS = 30 * 60_000;
/** Card BT1: a battery run (ten turns on one model) took 12 minutes on average and 23.1 at the most over the ten complete runs of 17 to 23 December; 45 minutes is twice the longest. */
export const SEATS_READING_JOB_HANDBACK_CAP_MS = 45 * 60_000;

/** Jobs that are not a page's: they keep the common figure (no busy hook of this card). */
const OTHER_JOBS: ReadonlySet<string> = new Set(["feeds", "bmoretgif", "seats-reading"].map((name) => `${JOB_PREFIX}${name}`));

/** A page's job: any job that isn't one of the daemon's others. */
const isPageJob = (identity: string): boolean => identity.startsWith(JOB_PREFIX) && identity !== `${JOB_PREFIX}payments` && !OTHER_JOBS.has(identity);

/**
 * Card HB4: a page's job is handed back only when its run and publish have ended, well or badly, and what the job's state has to say of them is written, all within
 * the cap above. Handed back between them (23 December, a rehearsal: nine tries of ten), the next holder read an older state and made the day again, or lost the
 * sources left to it, or restored a page that wasn't published yet.
 */
export function pageJobBusy(identity: string, pages: { jobBusy(job: string): boolean }, states: { owes(job: string): boolean } | null | undefined): boolean {
  if (!isPageJob(identity)) return false;
  const job = identity.slice(JOB_PREFIX.length);
  return pages.jobBusy(job) || states?.owes(job) === true;
}

/**
 * Card BT1: the readings job is not handed back while a battery run goes, nor before its figures are in the job's state: handed back between the two, the next holder
 * reads a state without them and measures the model again, and this node, no longer the holder, never writes them.
 */
export function seatsReadingJobBusy(running: string | null, states: { owes(job: string): boolean } | null | undefined): boolean {
  return running !== null || states?.owes("seats-reading") === true;
}

/**
 * Card PC1: the payments job is not handed back while its page reader reads, while an answer in the conversation is being made, nor before what the owner said or set
 * (a message, a cap, a choice, the fallback order) is in the job's state, which is written once a minute at most: handed back in that minute, the next holder went on without it.
 */
export function paymentsJobBusy(parts: { reading: boolean; answering: boolean }, states: { owes(job: string): boolean } | null | undefined): boolean {
  return parts.reading || parts.answering || states?.owes("payments") === true;
}

/**
 * What a seat's reading can still take once its hand-back is due, at the longest: one session, the put-back after it, two minutes more (usually it is a
 * few minutes). A due hand-back starts no second session (`leaving` in seats/read.ts), and one already running then has no more than this left.
 */
export const SEAT_READING_HANDBACK_CAP_MS = READING_TIMEOUT_MS + PUT_BACK_TIMEOUT_MS + TWO_MINUTES;

/** `reading`: the site a seat's reading is on now, which gives that seat the reading's time. */
export function handbackCapMs(identity: string, reading: SeatSite | null = null): number {
  if (reading !== null && identity === SEAT_IDENTITY[reading]) return SEAT_READING_HANDBACK_CAP_MS;
  if (identity === ABCD_VIDEO) return VIDEO_HANDBACK_CAP_MS;
  if (identity === HOME_ARCHIVE) return ARCHIVE_JOB_HANDBACK_CAP_MS;
  if (identity === `${JOB_PREFIX}payments`) return PAYMENTS_JOB_HANDBACK_CAP_MS;
  if (identity === `${JOB_PREFIX}seats-reading`) return SEATS_READING_JOB_HANDBACK_CAP_MS;
  if (isPageJob(identity)) return PAGE_JOB_HANDBACK_CAP_MS;
  return HANDBACK_WAIT_MS;
}

/** When the seat's reading ended, if this is a seat: the usual wait is counted from then, so a turn that runs at a long reading's end is not handed over under. */
export function handbackCountsFrom(identity: string, readingEndedAt: (site: SeatSite) => number | null): number | null {
  const site = SEAT_SITES.find((s) => SEAT_IDENTITY[s] === identity);
  return site ? readingEndedAt(site) : null;
}
