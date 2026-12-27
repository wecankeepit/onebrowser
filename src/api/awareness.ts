/**
 * What the awareness panel reads.
 *
 * The owner asked for something on the mini's own desktop that says what the
 * daemon is doing while it is doing it, so that a person at that keyboard is
 * never guessing. The idle pages answer that per profile on the second display;
 * this answers it for the machine, in one small always-legible list, and it
 * scales — the owner expects many more profiles than three, and a row each
 * is the only shape that survives that.
 *
 * One row per profile: who it is, what state it is in, what it is doing right
 * now or "idle", the challenge if one is waiting, and where the live view is.
 * Everything comes from the same activity log the idle pages read, so the two
 * surfaces cannot disagree — which matters most in the moment someone is
 * standing at the machine trying to decide which to believe.
 *
 * Loopback only, like the idle page, and for the same reason: it is the
 * daemon's own furniture and it has no business being reachable from the
 * tailnet. Unlike the idle page it needs the token, because it names every
 * profile at once and the panel is a child of the daemon that can be given one.
 */
import type { FastifyReply, FastifyRequest } from "fastify";
import type { Registry } from "../registry/index.ts";
import { describe, type ActivityLine } from "../policy/activity.ts";
import { isLoopbackRequest } from "./idle.ts";

export interface AwarenessRow {
  profile: string;
  /** running, stopped, disabled — the status document's word. */
  state: string;
  /** "reading nytimes.com · 2.1 s", or null when nothing is running. */
  doing: string | null;
  /** "login — you are needed", or null. */
  challenge: string | null;
  /** Where to go and look, printed on the row because the panel cannot be clicked. */
  liveUrl: string;
  /**
   * M22: "4 sites, 1 signed out", or null for a profile that has none.
   *
   * A count and not rows. The panel's one promise is that it scales — the
   * owner expects many more profiles than three, and a row each is the only
   * shape that survives that — so a `google` profile with 55 sites getting 55
   * rows would destroy the thing rather than extend it. What a person standing
   * at the machine needs from this surface is whether anything needs them, and
   * a number answers that; which site is a question for the dashboard.
   */
  sites: string | null;
}

export interface AwarenessDocument {
  /** True while anything is running, or has run in the last few seconds. */
  busy: boolean;
  rows: AwarenessRow[];
}

/**
 * Active first, then anything waiting on a person, then the rest by name.
 *
 * A panel is read top-down and glanced at rather than studied, so the row that
 * needs something has to be where the eye lands.
 */
export function sortRows(rows: readonly AwarenessRow[]): AwarenessRow[] {
  const rank = (row: AwarenessRow): number => {
    if (row.challenge) return 0;
    if (row.doing) return 1;
    return 2;
  };
  return [...rows].sort((a, b) => rank(a) - rank(b) || a.profile.localeCompare(b.profile));
}

/** The longest-running thing this profile is doing, as one line. */
export function doingLine(lines: readonly ActivityLine[]): string | null {
  const first = lines[0];
  if (!first) return null;
  const more = lines.length > 1 ? ` (+${lines.length - 1})` : "";
  return `${describe(first)}${more}`;
}

/**
 * The sites line for one profile's row, M22.
 *
 * Says how many, and how many are waiting on a sign-in, and nothing else. The
 * signed-out count is separate rather than folded in because it is the half
 * that might make somebody walk over to the machine.
 */
export function sitesLine(
  sites: ReadonlyArray<{ last_result: string | null }> | undefined,
): string | null {
  if (!sites || sites.length === 0) return null;
  const out = sites.filter((site) => site.last_result === "login_required").length;
  const noun = sites.length === 1 ? "site" : "sites";
  return out === 0 ? `${sites.length} ${noun}` : `${sites.length} ${noun}, ${out} signed out`;
}

export function awarenessDocument(registry: Registry): AwarenessDocument {
  const status = registry.status();
  const rows = status.profiles.map((profile) => {
    const open = registry.store.openChallenges(profile.id)[0] ?? null;
    return {
      profile: profile.id,
      state: profile.state,
      doing: doingLine(registry.activity.lines(profile.id)),
      challenge: open
        ? `${open.kind.replace(/_/g, " ")} — you are needed`
        : profile.signed_out
          ? `signed out since ${profile.signed_out.since.slice(0, 10)}; no attempt is open` // card SO1: the card was abandoned, the knowledge stays
          : null,
      liveUrl: `/ui/live/${encodeURIComponent(profile.id)}`,
      sites: sitesLine(profile.sites),
    } satisfies AwarenessRow;
  });
  return { busy: registry.activity.busy(), rows: sortRows(rows) };
}

export function registerAwarenessRoute(
  app: { get: (path: string, handler: (request: FastifyRequest, reply: FastifyReply) => unknown) => unknown },
  options: { registry: Registry },
): void {
  app.get("/api/awareness", async (request, reply) => {
    if (!isLoopbackRequest(request)) {
      return reply.code(404).type("text/plain; charset=utf-8").send("no such page\n");
    }
    return reply.send(awarenessDocument(options.registry));
  });
}
