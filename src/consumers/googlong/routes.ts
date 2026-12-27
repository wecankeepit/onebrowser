/**
 * Turning a request document into an answer, contract section 4.
 *
 * The routes are thin on purpose. `search` and `videos` are §4.7 engine
 * recipes with their own names kept for compatibility, `engine` names one
 * directly, and `health` is the only one that does not touch a browser.
 * Everything else — the pacing, the class boundary, the breaker — belongs to
 * the daemon and is not re-implemented here.
 */
import type { Registry } from "../../registry/index.ts";
import type { AuthState, ProfileState } from "../../api/status.ts";
import { engineFor, engineIds, BadEngineRequest, type EngineRequest } from "../../engines/index.ts";
import { failure, success, type Envelope, type HealthEnvelope } from "./envelope.ts";
import { ROUTE_BUDGET_MS } from "./worker.ts";
import { brokenSince, lastProbe } from "../../schedule/engine-probe.ts";

/**
 * Section 2: the cache is a courtesy with a stated lifetime.
 *
 * Here rather than beside the handler because §4.9's tokens are minted with it
 * — a token must outlive nothing and must not die before the answer that
 * carried it — and a lifetime that two files each decide is two lifetimes.
 */
export const CACHE_TTL_MS = 24 * 3_600_000;

/**
 * What shape this route's answers currently have.
 *
 * The cache key was the route and the canonical body, nothing else, and that
 * was wrong in a way only time reveals: on 8 September 2026 googlong asked for
 * `midreal Macaron Chen ai` and got a twenty-four-hour-old answer from before
 * `missingTerms` existed, so not one item carried the field the contract had
 * just gained. The answer was not stale — the body was identical and the cache
 * was working exactly as designed — but the *shape* had changed underneath it.
 *
 * So the shape is part of the key. Bump the number for a route whenever its
 * parser's output changes: a new field, a removed one, a field that starts
 * meaning something different. Existing rows then simply miss, which is the
 * cheapest possible way to be right — one extra fetch, once, per query.
 *
 * Not derived from a hash of the parser source, deliberately. A whitespace
 * change would invalidate every cached answer in the store, and a version
 * nobody has to think about is a version that says nothing about intent.
 */
export const SHAPE_VERSION: Readonly<Record<string, number>> = {
  // 2: missingTerms, contract 1.2.10 §4.2/§4.3.
  // 3: resolveToken on linkless results, §4.9. A cached answer from before this
  //    carries none, so every token in it would be one `resolve` cannot honour
  //    — an answer that looks complete and has no working half.
  search: 3,
  videos: 3,
  // 3: the same bump, since `engine` carries tapesearch, quodb and ia_scholar
  // and the route cannot tell them apart in a key built from the body alone.
  engine: 3,
  "tapesearch/episode": 1,
  health: 1,
  // §4.9 answers tokens rather than pages and is never cached; the entry is
  // here so the table lists every route rather than most of them.
  resolve: 1,
};

/** The shape number for a route, defaulting to 1 for anything not listed. */
export function shapeVersion(route: string): number {
  return SHAPE_VERSION[route] ?? 1;
}

/**
 * Section 2: the cache key is the route, the shape its answers have, and the
 * canonical body.
 */
/**
 * The caller's `maxAge`, in seconds, M29: how old a cached answer may be for
 * this ask. Absent is the 24 hours; `0` is fresh. Anything that is not a
 * number of seconds, 0 or more, is refused rather than guessed at.
 */
export function maxAgeFrom(body: Record<string, unknown>): { maxAgeMs?: number } | Envelope {
  const value = body["maxAge"];
  if (value === undefined) return {};
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return failure("bad_request", "maxAge must be a number of seconds, 0 or more (0 means fresh)");
  }
  return { maxAgeMs: value * 1000 };
}

/**
 * Section 2: the cache key is the route, the shape its answers have, and the
 * canonical body — **less `maxAge`**, which says how old an answer may be, not
 * which answer: with it in the key, a fresh ask would neither find nor refresh
 * the entry every other caller reads.
 */
export function cacheKey(route: string, body: Record<string, unknown>): string {
  const { maxAge: _howOld, ...which } = body;
  body = which;
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>)
          .filter(([, v]) => v !== undefined && v !== null)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, v]) => [k, canonical(v)]),
      );
    }
    return value;
  };
  return `${route}@${shapeVersion(route)}:${JSON.stringify(canonical(body))}`;
}

/**
 * Section 4.1's vocabulary, external on the left, internal on the right. The
 * consumer never sees an internal state: "signed_in" is this daemon's word and
 * "authenticated" is the contract's, and translating in one place is what stops
 * them drifting into each other.
 */
export function externalProfileState(
  auth: string | null | undefined,
): "ready" | "authenticated" | "expired" | "missing" {
  switch (auth) {
    case "n/a":
      return "ready";
    case "signed_in":
      return "authenticated";
    case "login_required":
      return "expired";
    default:
      return "missing";
  }
}

/**
 * What a profile's process state does to the auth it reports, §4.1.
 *
 * **A sleeping profile is signed in.** M21 stops its Chrome to give the memory
 * back and keeps the session on disk; `ensureAwake` starts it again on the next
 * request, measured at about half a second. Its keepalive record — which is
 * where `auth` comes from — is untouched by any of that.
 *
 * It used to report `missing`, which in §4.1 means *no such profile*, so a
 * consumer reading health saw a signed-in `social:linkedin` as absent and
 * declined the row. **The profile was working exactly as designed and the
 * answer said it did not exist.** Nor only for `social:*`: every Tier 1 row
 * runs on `anonymous`, which `maySleep` allows to sleep ("nothing to lose") —
 * by the dashboard's Sleep button, or by an `idle_after` if one is ever set.
 * (The live config sets none for it today, so it does not sleep on its own;
 * the first draft of this comment said it did.)
 *
 * The other non-running states keep `unknown` → `missing`, and that is a
 * deliberate stop rather than an oversight: `disabled` is a profile the
 * owner switched off, `crashed` one that failed, `starting` one whose
 * browser is not up yet. A consumer *should* decline those, and widening this
 * to them would be a claim about states nobody here has measured against a
 * caller's behaviour. `starting` is the one worth watching — the API answers
 * before the launch loop runs, so there is a window at boot where a healthy
 * profile reads as missing. Nothing has reported it; it is written down here so
 * the next person meets a note rather than a surprise.
 */
export function authAsReported(state: ProfileState, auth: AuthState): AuthState {
  return state === "running" || state === "sleeping" ? auth : "unknown";
}

/** `anon` is this daemon's id; `anonymous` is the contract's. */
export function externalProfileName(id: string): string {
  return id === "anon" ? "anonymous" : id;
}

/**
 * Card v2: the profiles a queue with an `engines` list is told of: those its engines open, and any a consumer may
 * name in `fetch` (`reachable_by_consumers`). Nothing else of the registry; no list, every profile.
 */
export function profilesShownFor(registry: Registry, engineIds: readonly string[]): (profileId: string) => boolean {
  const used = new Set(engineIds.flatMap((id) => engineFor(id)?.profile ?? []));
  return (profileId) => used.has(profileId) || registry.profile(profileId)?.reachable_by_consumers === true;
}

export function health(registry: Registry, version: string, shown: (profileId: string) => boolean = () => true): HealthEnvelope {
  const status = registry.status();
  const listed = status.profiles.filter((profile) => shown(profile.id));

  const profiles: HealthEnvelope["profiles"] = {};
  const asleep: string[] = [];
  for (const profile of listed) {
    profiles[externalProfileName(profile.id)] = externalProfileState(
      authAsReported(profile.state, profile.auth),
    );
    if (profile.state === "sleeping") asleep.push(externalProfileName(profile.id));
  }

  const breaker: HealthEnvelope["breaker"] = {};
  for (const profile of listed) {
    breaker[externalProfileName(profile.id)] = profile.breaker?.state === "open" ? "open" : "closed";
  }

  /**
   * These four numbers say what googlong may ask of Google, so since M16 they
   * come from the google recipe rather than from the anonymous profile's
   * pacing. They were the same number until the profile ceiling stopped being
   * a politeness rule and became a runaway guard; reporting the guard here
   * would now tell googlong it may search six hundred times an hour, which is
   * false — the recipe's forty is what binds, and per-domain binds beneath it.
   */
  const google = engineFor("google")!;

  return {
    ok: true,
    version,
    profiles,
    asleep,
    cadence: {
      googleMinGapSec: Math.round(google.cadence.minGapMs / 1000),
      googleJitterSec: Math.round(google.cadence.jitterMs / 1000),
      googlePerHour: google.cadence.perHour,
      googlePerDay: google.cadence.perDay,
      inFlight: 1,
    },
    breaker,
  };
}

/**
 * Section 4.7: health lists the engines with their profile, cadence and state,
 * so a consumer can see what it may ask for without asking and finding out.
 */
export function engines(registry: Registry, only?: readonly string[]): Record<string, unknown> {
  const status = registry.status();
  const out: Record<string, unknown> = {};

  // Card v2: a queue with an `engines` list is told of those engines alone.
  for (const id of engineIds().filter((id) => !only || only.includes(id))) {
    const recipe = engineFor(id)!;
    const health = registry.store.engineHealth(id);
    const profile = status.profiles.find((p) => p.id === recipe.profile);
    const holds = registry.holds;
    const elsewhere = holds ? holds.governs(recipe.profile) && !holds.held(recipe.profile) : false;
    const state =
      !profile || profile.state !== "running"
        ? "paused"
        : profile.breaker?.state === "open"
          ? "paused"
          : profile.auth === "login_required"
            ? "auth_required"
            : "ready";

    out[id] = {
      profile: externalProfileName(recipe.profile),
      state,
      describe: recipe.describe,
      cadence: {
        minGapSec: Math.round(recipe.cadence.minGapMs / 1000),
        jitterSec: Math.round(recipe.cadence.jitterMs / 1000),
        perHour: recipe.cadence.perHour,
        perDay: recipe.cadence.perDay,
      },
      // Contract §1.2: the engine budget is per recipe, so health says which.
      budgetSec: Math.round((recipe.budgetMs ?? ROUTE_BUDGET_MS["engine"]!) / 1000),
      /**
       * Whether anything checks this engine's parser against the live site.
       * "ready" is about the profile; without this, an engine nobody probes
       * would read as checked. Tier 3's jurisdiction recipes declare no probe,
       * since they never run on their own (ruled 29 September 2026).
       */
      probe: recipe.probe ? "weekly" : "none",
      /**
       * The parser's half, 4 October 2026: `state` above is the profile's and
       * read `ready` for an engine whose every probe had failed for two weeks.
       * The last real probe, or null when none has run (a first sighting and a
       * probe-less engine write a row without asking anything); and when the
       * engine stopped reading its page, with the reason, or null.
       */
      last_probe: lastProbe(health),
      // Card EH1: an engine on an identity this node governs by hold and does not hold has no verdict of its own here (its probes and reads are
      // the holder's, and either node may answer `health`): googlong skips an engine for a search while this is set, so a stale mark from
      // before a hand-over must not read as broken now. The holder's own store says it.
      broken_since: elsewhere ? null : brokenSince(health),
    };
  }
  return out;
}

/** Section 4.2/4.3/4.7: validate a body into something an engine can act on. */
export function engineRequestFrom(
  route: string,
  body: Record<string, unknown>,
): { engineId: string; request: EngineRequest } | Envelope {
  const engineId =
    route === "engine" ? String(body["engine"] ?? "") : route === "videos" ? "google_videos" : "google";

  if (!engineId) return failure("bad_request", 'the body must name an "engine"');
  const recipe = engineFor(engineId);
  if (!recipe) {
    return failure("not_found", `no engine called "${engineId}"; this daemon has ${engineIds().join(", ")}`);
  }

  const q = typeof body["q"] === "string" ? body["q"].trim() : "";

  // Strictly a number. A consumer sending "2" has a bug, and telling them so
  // is more use than quietly coercing it — this is a contract between two
  // programs, not a form a person filled in.
  const page = body["page"] === undefined ? 1 : body["page"];
  if (typeof page !== "number" || !Number.isInteger(page) || page < 1 || page > 20) {
    return failure("bad_request", '"page" must be a whole number from 1 to 20');
  }

  /**
   * Section 4.7 puts recipe options in `params`. googlong sent them at the top
   * level first, so both are accepted: anything that is not part of the
   * envelope is treated as a param when `params` does not already carry it.
   * Quietly, because a consumer migrating between two shapes we both agreed to
   * is not doing anything wrong and does not need a warning per request.
   */
  // `maxAge` (M29) is how old a cached answer may be — a field of the ask, not of the recipe.
  const ENVELOPE_KEYS = new Set(["engine", "q", "page", "gl", "hl", "raw", "params", "maxAge"]);
  let params: Record<string, string> = {};
  try {
    const given: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(body)) {
      if (!ENVELOPE_KEYS.has(key)) given[key] = value;
    }
    Object.assign(given, (body["params"] ?? {}) as Record<string, unknown>);
    params = recipe.validate ? recipe.validate(given) : {};
  } catch (error) {
    return failure("bad_request", (error as Error).message);
  }

  let query = q;
  if (recipe.derivesQuery) {
    try {
      query = recipe.queryFor!({ q, page, params });
    } catch (error) {
      return failure("bad_request", (error as Error).message);
    }
  }
  if (!query) {
    return failure(
      "bad_request",
      recipe.derivesQuery
        ? `"${engineId}" builds its query from its params, and they came to nothing`
        : 'the body must carry a non-empty "q"',
    );
  }

  return {
    engineId,
    request: {
      q: query,
      page,
      ...(typeof body["gl"] === "string" ? { gl: body["gl"] } : {}),
      ...(typeof body["hl"] === "string" ? { hl: body["hl"] } : {}),
      params,
    },
  };
}

export { BadEngineRequest, success };
