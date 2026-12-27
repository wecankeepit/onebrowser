/**
 * Card JG1 (23 December 2026): the one place that says which job's gate each part of the daemon is given. `main.ts` builds `jobHookups(jobGate)` once and hands
 * every part its own member, and names no job itself; a test sees, with a recording gate, which job each member asks, and reads `main.ts` to see that each part
 * takes its own. Before this, a part wired to the wrong job, or to none, was seen by no test: `main.ts` is not run by any.
 */
import { BMORETGIF_JOB } from "../bmoretgif/mirror.ts";
import { pageJobBusy, paymentsJobBusy, seatsReadingJobBusy } from "./handback-caps.ts";
import { JOB_PREFIX, PAGE_UNREAD_MS, type JobGate } from "./jobs.ts";
import { SEAT_IDENTITY, SEATS_READING_JOB, SEATS_READING_UNREAD_MS } from "./seats-reading-job.ts";
import type { SeatSite } from "../seats/catalog.ts";

export const FEEDS_JOB = "feeds";
/** The hold payments run under: whose page the owner is sent to where it is another machine's (card PC1). */
export const PAYMENTS_IDENTITY = `${JOB_PREFIX}payments`;

export interface JobHookups {
  /** The feeds' scheduler: one job, named here. */
  feeds: () => string | null;
  /** The front page and the pages beside it: each asks with its own job (`pageJobName(id)`), which `pages.ts` supplies. */
  pages: JobGate;
  /** bmoreTGIF's twin requests, its saves and its make's route: one job, named here. */
  bmoretgif: () => string | null;
  /** bmoreTGIF's mirror (`gatedMirror` names the job). */
  mirror: JobGate;
  /** The seats' daily reading (`SeatsReadingGate` names the job). */
  seatsReading: JobGate;
  /** Payments (`PaymentsJob` names the job). */
  payments: JobGate;
  /** Card BT1: the hermes battery: one machine measures, the holder of `job-seats-reading`; the follower reads the figures where it does not. One job, named here. */
  battery: () => string | null;
  /** What QF1 asks of an identity named `job-<name>`: the name. */
  failing: JobGate;
}

export function jobHookups(gate: JobGate): JobHookups {
  return {
    feeds: () => gate(FEEDS_JOB),
    pages: (job) => gate(job, PAGE_UNREAD_MS),
    bmoretgif: () => gate(BMORETGIF_JOB),
    mirror: (job) => gate(job),
    // Card BT1: a second reading costs little and a day without one more, so it waits an hour for a state that can't be read; the battery, which costs credit, as long as it takes.
    seatsReading: (job) => gate(job, SEATS_READING_UNREAD_MS),
    payments: (job) => gate(job),
    battery: () => gate(SEATS_READING_JOB),
    failing: (job) => gate(job),
  };
}

export interface JobBusyParts {
  /** The job states: what a job's state still has to say. Null until the bridge's part of the daemon is up. */
  states: () => { owes(job: string): boolean } | null;
  /** A page's run or publish, by the job's name. */
  pages: { jobBusy(job: string): boolean };
  /** Payments' page reader, and the answer being made in the conversation. */
  paymentsReading: () => boolean;
  paymentsAnswering: () => boolean;
  /** The model the hermes battery is measuring, or null. */
  batteryRunning: () => string | null;
  /** The site a seat's reading is on now, or null (`SeatReader.reading`). */
  readingSite?: () => SeatSite | null;
}

/**
 * Cards HB2, HB4, BT1 and PC1: whether a job (`job-<name>`) is at work here, so that it is not handed back now. One join, which `main.ts` gives its parts and a test runs.
 * A seat's reading is such work, on the seat it reads and on the readings job: handed back under it, two machines used one account at once, and the catalog it
 * made never reached the job's state.
 */
export function jobBusyHook(parts: JobBusyParts): (identity: string) => boolean {
  return (identity) => {
    if (identity === PAYMENTS_IDENTITY) return paymentsJobBusy({ reading: parts.paymentsReading(), answering: parts.paymentsAnswering() }, parts.states());
    const reading = parts.readingSite?.() ?? null;
    if (reading !== null && identity === SEAT_IDENTITY[reading]) return true;
    if (identity === `${JOB_PREFIX}${SEATS_READING_JOB}`) return reading !== null || seatsReadingJobBusy(parts.batteryRunning(), parts.states());
    return pageJobBusy(identity, parts.pages, parts.states());
  };
}
