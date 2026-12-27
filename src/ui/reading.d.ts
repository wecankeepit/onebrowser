/**
 * Types for `reading.js`, which is plain browser JavaScript because it is
 * served to a tablet as-is.
 *
 * Hand-written rather than generated, and **kept minimal on purpose**: this
 * declares what the tests and the page actually use. A declaration file that
 * describes more than is used is a second source of truth that drifts from the
 * first.
 *
 * `tsc` refused the test before this existed while `vitest` ran it happily —
 * the second time in one evening that the runner accepted something the
 * typechecker would not, and the runner is not the one that stops a mistake
 * reaching the next reader.
 */

/** The sandbox the mirror must carry, exactly. */
export const REQUIRED_SANDBOX: string;

/** The attribute name a neutralised `http-equiv` is renamed to. */
export const NEUTRALISED: string;

/** Thrown when the rendered mirror is not in the sandbox it must be in. */
export class MirrorNotSandboxed extends Error {}

/** A copy of `events` with every `meta http-equiv="refresh"` neutralised. */
export function neutraliseRefreshes(events: readonly unknown[]): unknown[];

/**
 * Mount a mirror of `events` inside `root` and assert the rendered sandbox.
 * Takes no replayer options, from anyone: that is the guarantee.
 */
export function mountMirror(
  events: readonly unknown[],
  root: HTMLElement,
): { iframe: HTMLIFrameElement };
