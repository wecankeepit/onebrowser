import {
  BadEngineRequest,
  type EngineCadence,
  type EngineDrive,
  type EngineRecipe,
  type EngineRequest,
  type EngineSnapshot,
  type EngineWall,
} from "./index.ts";

/** The three params, after validation. Exactly what §4.7's table will say. */
export interface NameKey {
  readonly first: string;
  readonly last: string;
  /** A town, county or state, when the host takes one and the caller has one. */
  readonly place?: string;
}

/** The params a name-keyed recipe accepts, and nothing else. */
export const NAME_KEYED_PARAMS = ["first", "last", "place"] as const;

export interface NameKeyedSpec {
  readonly id: string;
  /** The `engine` value in the envelope, when it differs from the id. */
  readonly engine?: string;
  /** Tier 1 is `anon` only; an instance may not quietly choose another. */
  readonly profile?: "anon";
  readonly describe: string;
  readonly cadence: EngineCadence;

  /** Whether this host takes a place at all, and whether it insists on one. */
  readonly place: "required" | "optional" | "unused";

  /**
   * The places the host's form offers, when it offers a fixed list rather than
   * a box: a `place` must be one of them, matched case-insensitively and passed
   * on in the site's own spelling. Tribute Archive's state picker, 29 September
   * 2026. A caller with a place the list lacks hears which ones it has.
   */
  readonly places?: readonly string[];

  /** Where a name goes on this host. */
  url(name: NameKey, request: EngineRequest): string;

  readonly parser: string;
  readonly waitFor?: string;
  readonly shell?: string;
  readonly drive?: EngineDrive;
  readonly budgetMs?: number;
  /** See EngineRecipe.settleMs. */
  readonly settleMs?: number;
  /** Statuses whose page may be the answer; see EngineRecipe.answersStatus. */
  readonly answersStatus?: readonly number[];

  /**
   * The public figure this instance is checked with, weekly, or none.
   *
   * A name rather than a string, because the prober calls `url()` and `url()`
   * takes a name. §7 of node2bio's contract and the owner's rail agree here:
   * a capture or a probe is of a public figure or an institution, never the
   * owner and never a private person.
   *
   * **Optional since 29 September 2026, and Tier 3 declares none.** A
   * jurisdiction recipe "never runs on its own" — only once the graph holds a
   * residence or a licence there — and a weekly search for a public figure on a
   * licensing board would be a run on its own. `health` says such an engine is
   * unprobed rather than let "ready" read as a check.
   */
  readonly probe?: NameKey;

  wall?(snapshot: EngineSnapshot): EngineWall | null;
}

/**
 * The one string the site is asked for, derived from the parts.
 *
 * node2bio was told to send `first` and `last` separately and not to pre-join
 * them, so the join lives here and in one place. It is what `q` becomes in the
 * envelope, what a log line shows, and what a `drive` types when a host ignores
 * its own URL — the three places a name could otherwise have three spellings.
 */
export function queryForName(name: NameKey): string {
  const full = `${name.first} ${name.last}`.replace(/\s+/g, " ").trim();
  return name.place ? `${full}, ${name.place}` : full;
}

/**
 * Build the recipe for one host.
 *
 * Everything below is the same for every instance by construction. An instance
 * that wanted a fourth param would have to change this file, which is the
 * point: §4.7's table says `first`, `last`, `place?` once for all of them.
 */
export function nameKeyedRecipe(spec: NameKeyedSpec): EngineRecipe {
  /**
   * The name behind a request.
   *
   * On every caller path `validate` has already run, so both names are present.
   * The one path where they are not is the weekly probe, which builds its
   * request with `probeParams(recipe)` — and that helper hands `validate` a
   * sentinel key, catches the refusal this template correctly raises, and
   * passes `{}`. So empty params means the prober, and the prober gets the
   * declared public figure rather than a name parsed back out of `q`, which
   * would be a second spelling of the name free to disagree with the first.
   */
  function nameFrom(request: EngineRequest): NameKey {
    const params = request.params;
    if (Object.keys(params).length === 0) {
      // The prober's request; an unprobed instance searches for nobody.
      if (spec.probe) return spec.probe;
      throw new BadEngineRequest(`${spec.id} declares no probe and was asked with no name`);
    }
    const first = params["first"];
    const last = params["last"];
    if (!first || !last) {
      throw new BadEngineRequest(`${spec.id} needs both "first" and "last"`);
    }
    const place = params["place"];
    return place ? { first, last, place } : { first, last };
  }

  return {
    id: spec.id,
    engine: spec.engine ?? spec.id,
    profile: spec.profile ?? "anon",
    describe: spec.describe,
    cadence: spec.cadence,
    parser: spec.parser,
    ...(spec.waitFor === undefined ? {} : { waitFor: spec.waitFor }),
    ...(spec.shell === undefined ? {} : { shell: spec.shell }),
    ...(spec.drive === undefined ? {} : { drive: spec.drive }),
    ...(spec.budgetMs === undefined ? {} : { budgetMs: spec.budgetMs }),
    ...(spec.settleMs === undefined ? {} : { settleMs: spec.settleMs }),
    ...(spec.answersStatus === undefined ? {} : { answersStatus: spec.answersStatus }),
    ...(spec.wall === undefined ? {} : { wall: spec.wall.bind(spec) }),

    /**
     * The probe query, as the health route and the prober's log will show it.
     * Derived from the same name `url()` will be given, so the two cannot say
     * different things about what was asked.
     */
    ...(spec.probe ? { probe: queryForName(spec.probe) } : {}),

    /**
     * §4.7: this recipe's `q` is derived, not sent.
     *
     * The route refuses a body with no `q` — correctly, for every engine whose
     * query *is* the thing the caller typed. A name-keyed recipe is the other
     * case, and says so here rather than making node2bio pre-join a name it was
     * told to send in parts.
     */
    derivesQuery: true,

    /** Declared for the ledger and test/engine-params.test.ts, which holds it to `validate`. */
    params: NAME_KEYED_PARAMS,

    queryFor(request) {
      return queryForName(nameFrom(request));
    },

    url(request) {
      return spec.url(nameFrom(request), request);
    },

    /**
     * Three keys, and a refusal that names them.
     *
     * §4.7 makes an unknown param `bad_request` so a consumer learns about a
     * typo instead of silently getting unfiltered results — and for a search
     * about a person, "silently unfiltered" means rows about somebody else.
     */
    validate(params) {
      const allowed = new Set<string>(NAME_KEYED_PARAMS);
      const out: Record<string, string> = {};
      for (const [key, value] of Object.entries(params)) {
        if (!allowed.has(key)) {
          throw new BadEngineRequest(
            `${spec.id} does not take a "${key}" param; it takes ${NAME_KEYED_PARAMS.join(", ")}`,
          );
        }
        const text = String(value).trim();
        if (text === "") {
          throw new BadEngineRequest(`${spec.id}'s "${key}" param is empty`);
        }
        out[key] = text;
      }
      for (const key of ["first", "last"] as const) {
        if (out[key] === undefined) {
          throw new BadEngineRequest(`${spec.id} needs a "${key}" param`);
        }
      }
      if (spec.place === "unused" && out["place"] !== undefined) {
        throw new BadEngineRequest(
          `${spec.id} has no place field on its form, so it does not take a "place" param`,
        );
      }
      if (spec.place === "required" && out["place"] === undefined) {
        throw new BadEngineRequest(`${spec.id} needs a "place" param; its form insists on one`);
      }
      if (spec.places && out["place"] !== undefined) {
        const asked = out["place"].replace(/\s+/g, " ").toLowerCase();
        const theirs = spec.places.find((place) => place.toLowerCase() === asked);
        if (theirs === undefined) {
          throw new BadEngineRequest(
            `"${out["place"]}" is not one of the ${spec.places.length} places ${spec.id}'s form offers; it takes ${spec.places.join(", ")}`,
          );
        }
        out["place"] = theirs;
      }
      return out;
    },
  };
}
