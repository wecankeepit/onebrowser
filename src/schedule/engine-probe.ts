/**
 * One dull question a week, to each engine, to find out whether it still works.
 *
 * Google stopped publishing result destinations on 8 September 2026. Every row
 * was dropped for want of a URL, `google/search` answered `ok` with zero
 * results, and nobody knew for four days. The parse suite would have caught it
 * the moment anybody refreshed a fixture, and nothing ever refreshed one — a
 * test that only works when somebody happens to do the thing it depends on.
 *
 * `scripts/refresh-fixtures.mjs` is that chore made explicit, and it is still
 * worth having for refreshing fixtures deliberately. This is the part that does
 * not need anybody to remember: the daemon asks each engine its own declared
 * question once a week and looks at what comes back.
 *
 * Three things it deliberately does.
 *
 * **It goes through `runEngine`**, the same path a consumer's request takes,
 * rather than fetching and parsing on the side. A probe that exercised
 * something adjacent to the real path would pass on the day the real path
 * broke, which is the failure it exists to prevent.
 *
 * **It skips a walled site and says so.** The daemon refuses consumer requests
 * for a site with an open challenge; a weekly probe that walked into that wall
 * anyway would be the careful thing being the careless one.
 *
 * **It checks one engine per tick at most.** Five navigations in one minute
 * because the daemon happened to start is a burst; spread across ticks they
 * become five over five minutes, and after the first week they stagger
 * themselves.
 *
 * A first sighting is *scheduled* rather than checked, the same rule keep-alive
 * and reset follow: starting the daemon never causes traffic as a side effect.
 * So a fresh install learns nothing for a week, which is the price of that rule
 * and is worth it.
 */
import type { Registry } from "../registry/index.ts";
import type { EngineHealth } from "../store/index.ts";
import { engineFor, engineIds } from "../engines/index.ts";
import { pendingChallengeFor } from "../challenge/pending.ts";
import { registrableOf } from "../policy/resolve.ts";
import type { Envelope } from "../consumers/googlong/envelope.ts";

/** Weekly. Often enough to bound a silence, rare enough to cost nothing. */
export const PROBE_EVERY_MS = 7 * 24 * 3_600_000;

export interface ProbeOutcome {
  engine: string;
  /**
   * `no_links` is the third state, and it is a fact about the site rather than
   * a failure of ours: the page parsed, and it carried no destinations. It
   * raises no attention row and clears itself on the first probe after the site
   * starts publishing links again.
   */
  state: "ok" | "no_links" | "broken" | "skipped";
  detail: string;
}

/**
 * What the probe asks for, which for Google is "and I will take linkless rows".
 *
 * Asking the way a caller without `accept_unlinked` asks meant the probe got
 * `parse_failed` from a page it can read perfectly, and opened an attention row
 * that could never close. Asking *with* the flag does not make it blind to the
 * thing that broke, because the signal moved: it is no longer whether the
 * answer succeeded but whether the results carry links, which one probe now
 * reports either way.
 *
 * The recipe is asked whether it takes the flag rather than a list being kept
 * here — `validate` is where an engine already declares what it accepts, and a
 * second list would be a second thing to forget. A recipe that refuses it says
 * so by throwing, which is the same answer as "this engine does not have
 * linkless results".
 */
export function probeParams(recipe: { validate?: (params: never) => Record<string, string> }): Record<string, string> {
  try {
    return recipe.validate?.({ accept_unlinked: true } as never) ?? {};
  } catch {
    return {};
  }
}

/**
 * Did the results carry destinations?
 *
 * `null` when the question does not apply — no results to judge, or an engine
 * whose results have no `url` field at all. Keyed on the field being *present*
 * and null rather than on it being falsy, so a future engine that does not
 * publish URLs is not reported as a site that stopped publishing them.
 */
export function linksIn(results: readonly unknown[]): "published" | "none" | null {
  const rows = results.filter(
    (row): row is { url: unknown } => typeof row === "object" && row !== null && "url" in row,
  );
  if (rows.length === 0) return null;
  return rows.some((row) => typeof row.url === "string" && row.url.length > 0) ? "published" : "none";
}

/** The engine whose turn it is, or null when none is due. */
export function dueEngine(registry: Registry, now: number, allowed: (id: string) => boolean = () => true): string | null {
  for (const id of engineIds()) {
    // Card V5: one that may not be asked here (another node's profile) is passed over, not left to hold up the rest.
    if (!allowed(id)) continue;
    const health = registry.store.engineHealth(id);
    if (!health) return id;
    if (now - new Date(health.checked_at).getTime() >= PROBE_EVERY_MS) return id;
  }
  return null;
}

/** The first sighting of an engine that has a probe: a row, but not a check. */
export const SEEN_NOT_CHECKED = "not checked yet; first check is a week from now";

/**
 * An engine that declares no probe. Said so from its first sighting: until
 * 4 October 2026 these were seeded with SEEN_NOT_CHECKED too, which promised a
 * check that was never coming (docs/engines-health-2026-10-04.md).
 */
export const NOT_PROBED = "not probed: this engine declares no probe and runs only when asked";

/** What a probe-less engine's row says once the weekly turn has reached it. */
export const NO_PROBE_DECLARED = "no probe query declared";

/**
 * Record a first sighting without asking anything, so starting the daemon is
 * never the reason traffic happens. A probe-less engine's row says so; one
 * seeded before that was fixed is corrected in place, its time kept.
 */
export function scheduleUnseen(registry: Registry, now: number): string[] {
  const scheduled: string[] = [];
  for (const id of engineIds()) {
    const probed = Boolean(engineFor(id)?.probe);
    const seen = registry.store.engineHealth(id);
    if (seen) {
      if (!probed && seen.detail === SEEN_NOT_CHECKED) registry.store.setEngineHealth({ ...seen, detail: NOT_PROBED });
      continue;
    }
    registry.store.setEngineHealth({
      engine: id,
      checked_at: new Date(now).toISOString(),
      ok: true,
      detail: probed ? SEEN_NOT_CHECKED : NOT_PROBED,
      broken_since: null,
      links: null,
    });
    scheduled.push(id);
  }
  return scheduled;
}

/**
 * The last real probe in a row, or null when none has run: a first sighting
 * and a probe-less engine's turn both write a row without asking anything.
 */
export function lastProbe(health: EngineHealth | null): { at: string; result: "ok" | "broken"; detail: string | null } | null {
  if (!health) return null;
  if (health.detail === SEEN_NOT_CHECKED || health.detail === NOT_PROBED || health.detail === NO_PROBE_DECLARED) return null;
  return { at: health.checked_at, result: health.ok ? "ok" : "broken", detail: health.detail };
}

/** When and why an engine stopped reading its page, or null while it reads it. */
export function brokenSince(health: EngineHealth | null): { at: string; reason: string | null } | null {
  if (!health?.broken_since) return null;
  return { at: health.broken_since, reason: health.detail };
}

/**
 * Read one envelope as a verdict.
 *
 * `parse_failed` is the answer this exists to notice, and it already carries
 * the sentence worth repeating — "the page showed 7 results and none could be
 * read". Everything else that fails is the site or the profile having a bad
 * day, which is not the engine being broken and must not raise a row that says
 * it is.
 */
export function verdictOf(envelope: Envelope): {
  ok: boolean;
  detail: string;
  links: "published" | "none" | null;
  /**
   * Did this answer say anything about the parser at all?
   *
   * False when the site or the profile was having a bad day — a 503, a wall, a
   * timeout, a browser that was not running. Those are not the engine being
   * broken, which this already knew; what it did not distinguish is that they
   * are not the engine being *fixed* either.
   *
   * Seen live on 13 September, two minutes after a restart: the migration made
   * `google` due again, the tick probed it while Chrome was still starting, the
   * answer was `upstream`, and the row cleared `broken_since` and announced
   * `engine.recovered` for an engine nobody had asked anything. The path was
   * always there — any broken engine whose weekly probe hit a transient error
   * would have "recovered" — and being made due is what fired it in seconds
   * rather than in a week.
   */
  checked: boolean;
} {
  const failed = envelope as {
    ok?: boolean;
    error?: { code?: string; message?: string };
    results?: unknown[];
  };
  if (failed.ok !== false) {
    const links = linksIn(failed.results ?? []);
    /**
     * Read from the results rather than from the warning that says the same
     * thing. The warning is a sentence written for a person — "7 of 7 results
     * carry no link" — and a health decision that depends on its wording breaks
     * the day somebody improves it. The field is right there and is the thing
     * the sentence is about.
     */
    if (links === "none") {
      return {
        ok: true,
        links,
        checked: true,
        detail: "reads its results page; the site is publishing no links",
      };
    }
    return { ok: true, links, checked: true, detail: "reads its results page" };
  }

  const code = failed.error?.code ?? "unknown";
  const message = failed.error?.message ?? "";
  if (code === "parse_failed") {
    return { ok: false, links: null, checked: true, detail: message || "the page could not be read" };
  }
  return { ok: true, links: null, checked: false, detail: `not checked: ${code}` };
}

/** `id: detail`, unless the detail already opens with the engine's name. */
export function said(id: string, detail: string): string {
  return detail.startsWith(`${id}:`) || detail.startsWith(`${id} `) ? detail : `${id}: ${detail}`;
}

export interface ProbeDeps {
  /** Injected so a test can answer without a browser. */
  run(registry: Registry, engine: string): Promise<Envelope>;
}

export async function probeEngine(
  registry: Registry,
  id: string,
  deps: ProbeDeps,
  now = Date.now(),
): Promise<ProbeOutcome> {
  const recipe = engineFor(id);
  const at = new Date(now).toISOString();
  const previous = registry.store.engineHealth(id);

  if (!recipe?.probe) {
    const detail = NO_PROBE_DECLARED;
    registry.store.setEngineHealth({
      engine: id,
      checked_at: at,
      ok: true,
      detail,
      broken_since: null,
      links: null,
    });
    return { engine: id, state: "skipped", detail };
  }

  const target = recipe.url({
    q: recipe.probe,
    page: 1,
    gl: null,
    hl: null,
    params: probeParams(recipe),
  } as never);
  const walled = pendingChallengeFor(registry, recipe.profile, target);
  if (walled) {
    // Said rather than passed over silently: "nothing happened" and "we chose
    // not to ask" look identical in a log that does not distinguish them.
    const detail = `skipped; ${walled.kind} is open on ${registrableOf(walled.url) ?? recipe.profile}`;
    registry.store.setEngineHealth({
      engine: id,
      checked_at: at,
      ok: previous?.ok ?? true,
      detail,
      // A wall is not the engine being broken, so it neither opens a row nor
      // closes one that was already open. The same for what we last knew about
      // its links: a check we chose not to make says nothing about them.
      broken_since: previous?.broken_since ?? null,
      links: previous?.links ?? null,
    });
    registry.record({ level: "info", type: "engine.probe_skipped", msg: said(id, detail) });
    return { engine: id, state: "skipped", detail };
  }

  // A run that throws (a tab that would not open, a browser closing under it) says nothing about the parser; recorded so, it waits for its next turn.
  let verdict: ReturnType<typeof verdictOf>;
  try {
    verdict = verdictOf(await deps.run(registry, id));
  } catch (error) {
    const why = String((error as Error)?.message ?? error).split("\n")[0]!.slice(0, 200);
    verdict = { ok: true, checked: false, links: null, detail: `skipped; the probe could not be run: ${why}` };
  }

  /**
   * Nothing was learned, so nothing is changed but the clock.
   *
   * The same rule the walled skip follows, and for the same reason: a check we
   * could not make is not evidence either way, so it neither opens a row nor
   * closes one. `checked_at` still moves, because the alternative is retrying
   * every tick — one navigation a minute at a site that is having a bad day,
   * which is the opposite of politeness.
   */
  if (!verdict.checked) {
    registry.store.setEngineHealth({
      engine: id,
      checked_at: at,
      ok: previous?.ok ?? true,
      detail: verdict.detail,
      broken_since: previous?.broken_since ?? null,
      links: previous?.links ?? null,
    });
    registry.record({ level: "info", type: "engine.probe_skipped", msg: said(id, verdict.detail) });
    return { engine: id, state: "skipped", detail: verdict.detail };
  }

  const brokenSince = verdict.ok ? null : (previous?.broken_since ?? at);
  registry.store.setEngineHealth({
    engine: id,
    checked_at: at,
    ok: verdict.ok,
    detail: verdict.detail,
    broken_since: brokenSince,
    links: verdict.links,
  });

  if (!verdict.ok && !previous?.broken_since) {
    // `parse_failed` already names the engine, so prefixing would say it twice.
    registry.record({ level: "warn", type: "engine.broken", msg: said(id, verdict.detail) });
  } else if (verdict.ok && previous?.broken_since) {
    registry.record({
      level: "info",
      type: "engine.recovered",
      msg: `${id} reads its results page again, after ${previous.broken_since}`,
    });
  }

  /**
   * And the third state's transitions, said once each rather than every week.
   *
   * Not a warning and not an attention row: a site that stops publishing links
   * is not this daemon being broken, and the owner cannot do anything about
   * it. It is in the log so that the day it changes is findable, which is the
   * thing nobody could do for 8 September.
   */
  if (verdict.links && previous?.links && verdict.links !== previous.links) {
    // Each branch writes its own type as a literal, because the vocabulary
    // check reads these as literals and a computed one is a type nobody was
    // told about — the same shape of silence as everything else this week.
    if (verdict.links === "none") {
      registry.record({
        level: "info",
        type: "engine.links_gone",
        msg: `${id} still reads its page, but the site has stopped publishing links`,
      });
    } else {
      registry.record({
        level: "info",
        type: "engine.links_back",
        msg: `${id} is publishing links again, after ${previous.checked_at}`,
      });
    }
  }

  const state = !verdict.ok ? "broken" : verdict.links === "none" ? "no_links" : "ok";
  return { engine: id, state, detail: verdict.detail };
}
