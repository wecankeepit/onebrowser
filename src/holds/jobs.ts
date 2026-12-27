/**
 * Card J1a (contract multi-node §12.1): a run-once job is an identity under §11, named `job-<name>` (`job-feeds`, `job-front-page`,
 * `job-localnews`, `job-bmoretgif`). Only the holder runs it. The hold document, its rule and the manager's tick are the identities' own
 * (a job has no pacers, no profile and no breaker, so its state is empty and a takeover waits the 30 s extra only).
 *
 * This is the gate each job asks before a run: `null` runs it, a sentence says why this node does not. Card V4: where the identity is not governed
 * (no `holds`, or `job-<name>` not in `holds.identities`) no other node is told of a run here, so only the mini runs it, as before holds; any other
 * node never does, so a job's block added to its config without the job's name runs nothing twice. The refusal is quiet: nothing is written, no run row, no event; the hold manager already says holds and takeovers.
 */
import type { Holds } from "./manager.ts";
import { doesUnshared } from "./mini.ts";

export const JOB_PREFIX = "job-";
export const jobIdentity = (name: string): string => `${JOB_PREFIX}${name}`;

/** The front page's job name; a further page's is its own id (`localnews`). */
export const FRONT_PAGE_JOB = "front-page";
export const pageJobName = (pageId: string): string => (pageId === "front" ? FRONT_PAGE_JOB : pageId);

/** Why this node does not run the job now, or null when it may. */
export type JobGate = (job: string, /** Card BT1: how long, at most, a state of the last holder that can't be read keeps this asker waiting, ms; absent, as long as it can't. */ unreadAtMostMs?: number) => string | null;

export function jobBlock(holds: Pick<Holds, "governs" | "usable" | "held" | "holder" | "node"> | null | undefined, job: string, node: string, now?: number, only?: boolean): string | null {
  const identity = jobIdentity(job);
  if (!holds?.governs(identity)) return doesUnshared({ node, only_computer: only }) ? null : `${identity}: not named in this node's holds, so it is the mini's to run`;
  if (holds.usable(identity, now)) return null;
  if (holds.held(identity, now)) return `${identity}: this node holds it and is waiting out the takeover`;
  const holder = holds.holder(identity);
  return holder && holder !== holds.node ? `${identity}: held by ${holder}` : `${identity}: not held by this node`;
}

/** Cards TS1 and JR1: a page waits this long for the last holder's state to be read, and then goes on (its state is not written until a read has succeeded). */
export const PAGE_UNREAD_MS = 5 * 60_000;
