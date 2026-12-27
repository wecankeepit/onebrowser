/**
 * Search engines as recipes, contract section 4.7.
 *
 * onebrowser is a personal SERP API for anything with a results page. Each
 * engine is a recipe on the mini — URL template, profile, cadence, parser,
 * fixtures, wall detection — and the consumer names the engine without knowing
 * any of that. `google`, `google_videos` and `tapesearch` keep their own routes
 * for compatibility and are recipes of the same name underneath.
 *
 * These are NOT the recipes in src/recipes/. Those log in to a site and
 * re-earn an entitlement, typing passwords; these read a public results page
 * and type nothing. Different risk, different lifetime, different file.
 *
 * The cadence lives on the recipe because engines differ in what they will
 * tolerate: Google is fine at four seconds between page loads, and
 * scholar.archive.org answered a single PDF fetch repeated five seconds apart
 * with a "Rate limit reached" page. A recipe that cannot say "I am slower than
 * that" would either crawl the polite engines or get the impolite ones blocked.
 */
import type { ErrorCode } from "../consumers/googlong/envelope.ts";

/** What a consumer asked for, after validation. */
export interface EngineRequest {
  q: string;
  page: number;
  gl?: string;
  hl?: string;
  params: Readonly<Record<string, string>>;
}

/** How often this engine may be asked, within the profile's own caps. */
export interface EngineCadence {
  minGapMs: number;
  jitterMs: number;
  perHour: number;
  perDay: number;
}

/** A page the engine served that is not results: a wall, not a failure to parse. */
export interface EngineWall {
  code: Extract<ErrorCode, "rate_limited" | "challenge" | "consent" | "auth_required">;
  message: string;
  retryAfterSec?: number;
  /**
   * Card IS1: a check the engine rests on by itself. No challenge row, no breaker sighting, no phone and no wall that moves with a hold: the route
   * answers `code` with the seconds of the engine's own rest (src/challenge/session-check.ts) and refuses the engine, without opening the site, until it ends.
   */
  rest?: boolean;
}

export interface EngineSnapshot {
  url: string;
  title: string;
  html: string;
  text: string;
}

export class BadEngineRequest extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BadEngineRequest";
  }
}

/**
 * How to make a client-rendered engine actually run the query.
 *
 * Most engines put the query in the URL and serve the results, so a navigation
 * is the whole interaction. Some render on the client and ignore the URL: the
 * page arrives as a shell and the results appear only after its own JavaScript
 * issues the search. For those, the recipe says where the box is and how to
 * submit, and the fetcher types the query the way a person would.
 *
 * What is typed here is a search query, never a secret. The recipes that type
 * secrets are in src/recipes/ and are a different thing with different rules.
 */
/**
 * One step of a portal's form, M29 Tier 3.
 *
 * Government portals are wizards: pick a county, pick a search type, press
 * Continue and wait for the server to redraw the page, then fill the box that
 * appeared. `fields` could not say any of that. A step list can, and it is still
 * the recipe's own reviewed procedure: every selector and every fixed value is in
 * the recipe; a caller supplies only the param values `validate` accepted, and
 * never a step.
 *
 * - `select` chooses an option, by a value fixed in the recipe or by a param,
 *   matched against the option's value or its visible label, case-insensitively.
 * - `fill` types a param into a box, and reads it back.
 * - `click` presses a control.
 * - `choose` presses the one element under a selector whose text is a param's
 *   value, for a dropdown that is not a `<select>`: an app's own list of
 *   buttons, as Tribute Archive's state picker is (29 September 2026). The text
 *   is compared whitespace-collapsed and trimmed, and exactly; none or several
 *   is a failure that names the step, never a guess. The selector is fixed in
 *   the recipe, so a caller chooses among the recipe's elements, never where
 *   to click.
 *
 * Any step may wait afterwards: `"postback"` for the page to be redrawn by the
 * server (an ASP.NET wizard's Continue, or a select that posts on change), or a
 * selector to become visible; and, before that, for the site's data request to
 * answer (`response`). Each step is bounded on its own.
 */
export type DriveStep = StepWaits &
  (
    | { readonly select: string; readonly value: string }
    | { readonly select: string; readonly param: string }
    | { readonly fill: string; readonly param: string }
    | { readonly click: string }
    | { readonly choose: string; readonly param: string }
  );

/** What a step may wait for once it has acted; see DriveStep. */
export interface StepWaits {
  readonly waitFor?: string;
  /**
   * An https URL prefix: after the step acts, wait for a response from an
   * address that starts with it — the site's own data request — before
   * `waitFor`. Listened for before the step acts, so a fast answer is not
   * missed. Added 29 September 2026 for Tribute Archive, whose search page
   * shows strangers until `/archiveapi/obituarysearch/` answers (measured at
   * 860 ms); beside the recipe's settle, not instead of it, since a response
   * that has arrived is not yet a page that has been redrawn.
   */
  readonly response?: string;
}

export interface EngineDrive {
  /** The search box, for a site that takes the query in one: it gets `queryFor(request)`. */
  input?: string;
  /**
   * Several boxes, for a site whose form takes a name in parts: selector to the
   * request param whose value goes in it. Added 29 September 2026 for Tribute
   * Archive's first-and-last-name form. A param the caller did not send leaves
   * its box empty. Exactly one of `input` and `fields`; `registerEngine` refuses
   * a recipe with both or neither.
   *
   * Still the mini typing under the recipe's reviewed procedure: the selectors
   * and the param names are fixed in the recipe, and a caller supplies only
   * values that `validate` has already accepted.
   */
  fields?: Readonly<Record<string, string>>;
  /**
   * A portal's form as an ordered list of steps; see DriveStep. Exactly one of
   * `input`, `fields` and `steps`. A step list always types first — its URL is
   * the form page by definition — and ends with its own last click, so `submit`
   * is ignored for it.
   */
  steps?: readonly DriveStep[];
  /** Press Enter in the (last) box, or click this selector. */
  submit: "enter" | string;
  /**
   * Type straight away: the recipe's URL is only the page with the form.
   *
   * By default the URL is tried as a results page first and the box is typed
   * only if nothing arrives. That is right for Tapesearch, whose URL carries
   * the query. For a site whose search cannot be loaded by address, the form
   * renders, reads as "the app is up and found nothing", and nothing would ever
   * be typed.
   */
  typeFirst?: boolean;
}

export interface EngineRecipe {
  /** The id a consumer names, and the key in `health.engines`. */
  readonly id: string;
  /** The `engine` value in the success envelope, which may differ from the id. */
  readonly engine: string;
  /** Which profile serves it. Google may only ever be the anonymous one. */
  readonly profile: string;
  readonly cadence: EngineCadence;
  /** One line for the humans, and for the health route. */
  readonly describe: string;

  /** Where to send the browser for this request. */
  url(request: EngineRequest): string;

  /**
   * The expression evaluated in the page. It returns
   * `{ sawContainer: boolean, results: [...], candidates: number }`.
   *
   * `sawContainer` is whether the parser recognised the page at all. A page it
   * does not recognise is `parse_failed` and never an empty success.
   *
   * `candidates` is how many rows the parser **believed were results** and
   * tried to turn into one — headings that survived the ads filter, list items
   * in the results list, table rows. It is what lets the caller tell "the site
   * found nothing" from "the site found things and we could not read them":
   * the second is a parse failure and used to be reported as an empty success.
   *
   * On 8 September 2026 Google stopped publishing result destinations, every
   * row was dropped for want of a URL, and `google/search` answered `ok` with
   * zero results for four days. `candidates` is the number that would have
   * said otherwise on the first one. It comes from the parser rather than from
   * a selector in the caller because only the parser knows what it considered;
   * a second definition of "what a result looks like", living in the caller and
   * free to drift from this one, is a rule that rots without ever failing.
   *
   * `refused`, optional, is the parser saying "I recognise this page and it is
   * not an answer", with the reason: `parse_failed` carrying that reason, never
   * a result. Added 29 September 2026 for a page that can show strangers as
   * the answer to a name search (Tribute Archive's stale list).
   */
  readonly parser: string;

  /**
   * Wait for this selector before parsing.
   *
   * Google and scholar.archive.org render results on the server, so by
   * domcontentloaded the results are there and neither sets this. A
   * client-rendered engine has nothing to parse at that moment, and without a
   * wait its parser reports `sawContainer: false` — a parse failure that is
   * really a timing bug, and one nothing in the registry would have caught.
   */
  readonly waitFor?: string;

  /**
   * How long the parser's answer must hold still before it is taken, in ms.
   *
   * `waitFor` says the answer has *started* to appear, and on two sites that
   * was not the answer (29 September 2026). Maryland's case search draws its
   * grid over a few hundred milliseconds, and a parse on the first row read 3
   * of 25. Tribute Archive's search page shows the home page's recent
   * obituaries — eighteen strangers — for about 560 ms before its results
   * replace them, with no spinner, title or address that differs between the
   * two. So a recipe may declare a settle: after `waitFor`, the parser is run
   * until what it returns (container, count, and every row's url and title)
   * has not changed for this long, within SETTLE_BOUND_MS; an answer still
   * changing at the bound is `upstream`, never taken.
   *
   * A settle is a bet on the site's speed, not a proof. A host whose stale
   * state can be told from its answer should also say so in its parser; see
   * `refused` on the parser's return.
   */
  readonly settleMs?: number;

  /**
   * A dull, stable query this engine can be checked with.
   *
   * The weekly probe asks it and looks at what comes back, so it wants to be
   * something that will still have answers next year and is nobody's business
   * to read in a log. Declared here rather than in the prober so that adding an
   * engine adds its own check, instead of adding it to a list somewhere else
   * that will be forgotten.
   */
  readonly probe?: string;

  /** Set when the URL alone does not run the query. See EngineDrive. */
  readonly drive?: EngineDrive;

  /**
   * What "the app rendered at all" looks like, separately from the results.
   *
   * It is the difference between two failures a consuming project treats
   * differently: googlong alerts on `parse_failed` as markup drift and treats
   * `upstream` as the site's problem. Without this, a results wait that times
   * out cannot tell them apart — the page may have never arrived, or it may
   * have arrived looking nothing like the parser expects.
   */
  readonly shell?: string;

  /**
   * How long this engine gets, when the route's default is not enough.
   *
   * Contract §1.2: `engine` is 10 s by default and overridable per recipe,
   * because a recipe is not one engine. An uncached Tapesearch transcript
   * search measured about 10.8 s three times running, so every fresh query
   * failed at 10 s and only cached ones succeeded.
   */
  readonly budgetMs?: number;

  /**
   * The query as it should reach the site, when that is not simply `request.q`.
   *
   * Tapesearch's `exact` param wraps the query in quotes, and the wrap has to
   * be in one place: it was in `url()` alone, and the typing fallback then
   * filled the box with the raw query — so an exact search that legitimately
   * matched nothing was silently re-run as a loose one. Both paths ask here.
   */
  readonly queryFor?: (request: EngineRequest) => string;

  /**
   * This recipe builds its own `q` from `params`, so the body need not carry one.
   *
   * Every engine until M29 was asked for a string the caller typed, so the route
   * refuses a body with no `q` and is right to. A name-keyed portal (§4.7,
   * `src/engines/name-keyed.ts`) is the other case: node2bio was told to send
   * `first` and `last` as separate strings and **not** to pre-join them, and
   * without this flag the first such request would have been refused for want of
   * the very field the answer said not to send. The route asks the recipe rather
   * than guessing from the presence of `queryFor`, which several engines set for
   * an unrelated reason.
   */
  readonly derivesQuery?: boolean;

  /**
   * The `params` keys this recipe takes, declared where a reader can see them.
   *
   * `validate` decides and stays the authority; this is the list a ledger or a
   * health page can print without calling code to find out. Optional while
   * recipes adopt it — an undeclared recipe is reported as undeclared, not
   * guessed at — and `test/engine-params.test.ts` holds every declared list to
   * what its `validate` actually accepts and refuses. `[]` means "takes none".
   */
  readonly params?: readonly string[];

  /**
   * HTTP statuses whose page may be the site's answer rather than an error.
   *
   * The engine route reads the status before the parser and turns a 404 into
   * `not_found`, which is right for almost every site. fastpeoplesearch is the
   * other kind: it answers "nobody by that name" with a 404 and a page that
   * says so. Measured 29 September 2026. For a status listed here the parser
   * reads the page first; if it recognises it (`sawContainer`), that is the
   * answer, and if not, the status's own error stands, so a site's generic
   * not-found page is still `not_found` and never `parse_failed`. Undeclared,
   * nothing changes.
   */
  readonly answersStatus?: readonly number[];

  /** The engine's own refusal pages, told apart from a parse failure. */
  wall?(snapshot: EngineSnapshot): EngineWall | null;

  /**
   * Validate the recipe-specific `params`. Unknown ones are `bad_request` per
   * section 4.7, so a consumer learns about a typo rather than silently getting
   * unfiltered results.
   */
  validate?(params: Readonly<Record<string, unknown>>): Record<string, string>;
}

const ENGINES = new Map<string, EngineRecipe>();

/** The longest a settle may take, quiet period included: a drive step's own bound. */
export const SETTLE_BOUND_MS = 10_000;

export function registerEngine(recipe: EngineRecipe): void {
  if (recipe.settleMs !== undefined && !(recipe.settleMs > 0 && recipe.settleMs < SETTLE_BOUND_MS)) {
    throw new Error(`${recipe.id}: settleMs must be above 0 and below ${SETTLE_BOUND_MS}`);
  }
  const drive = recipe.drive;
  if (drive) {
    const forms = [drive.input, drive.fields, drive.steps].filter((form) => form !== undefined);
    if (forms.length !== 1) {
      throw new Error(`${recipe.id}: a drive takes exactly one of "input", "fields" and "steps"`);
    }
    if (drive.steps) {
      if (drive.steps.length === 0) throw new Error(`${recipe.id}: a drive's steps are empty`);
      drive.steps.forEach((step, index) => {
        const problem = stepProblem(step);
        if (problem) throw new Error(`${recipe.id}: drive step ${index + 1} ${problem}`);
      });
    }
  }
  ENGINES.set(recipe.id, recipe);
}

/** What is wrong with one step, or null. Exported for the tests. */
export function stepProblem(step: DriveStep): string | null {
  const record = step as unknown as Record<string, unknown>;
  const actions = ["select", "fill", "click", "choose"].filter((key) => typeof record[key] === "string");
  if (actions.length !== 1) return "takes exactly one of select, fill, click and choose";
  if ("select" in step && ("value" in step) === ("param" in step)) {
    return "selects by exactly one of a fixed value and a param";
  }
  if ("fill" in step && typeof record["param"] !== "string") return "fills from a param, never a fixed value";
  if ("choose" in step && typeof record["param"] !== "string") return "chooses by a param, never a fixed text";
  if (record["waitFor"] !== undefined && typeof record["waitFor"] !== "string") return "waits for \"postback\" or a selector";
  if (record["response"] !== undefined && !(typeof record["response"] === "string" && record["response"].startsWith("https://"))) {
    return "waits for a response by an https URL prefix";
  }
  return null;
}

/**
 * Card G2: the Google recipes, which run on the profile `defaults.google_search_profile` names (`anon`, as before, or
 * the one `google_product: search` profile). Each says `profile: "anon"` in its own file; the line is applied here,
 * in `engineFor`, which is how every reader reaches a recipe (the fetch, the routes and their health, a queue's
 * `profiles` check, the scheduled probes), so all of them follow the one line.
 */
export const GOOGLE_SEARCH_ENGINES: ReadonlySet<string> = new Set(["google", "google_videos", "google_images"]);
let googleSearchProfile = "anon";

/** Card G2: set from the loaded config, at start and on every reload. */
export function setGoogleSearchProfile(profileId: string): void {
  googleSearchProfile = profileId;
}

/** Card G2b (b): the profile Google searching runs on, for a reader that is not a recipe (POST /api/search). */
export function googleSearchProfileId(): string {
  return googleSearchProfile;
}

/** Card G2: the profile a recipe runs on: the defaults line's for the Google recipes, the recipe's own for the rest. */
export function recipeProfile(recipe: EngineRecipe): string {
  return GOOGLE_SEARCH_ENGINES.has(recipe.id) ? googleSearchProfile : recipe.profile;
}

export function engineFor(id: string): EngineRecipe | undefined {
  const recipe = ENGINES.get(id);
  if (!recipe) return undefined;
  const profile = recipeProfile(recipe);
  return profile === recipe.profile ? recipe : { ...recipe, profile };
}

/** The ids written out for the config's check (card v2); pinned to `engineIds()` by test/engines-ids.test.ts. */
export { ENGINE_CADENCES, ENGINE_IDS } from "./ids.ts";

export function engineIds(): string[] {
  return [...ENGINES.keys()].sort();
}

/** Engines register themselves on import; one place knows the list. */
export async function loadEngines(): Promise<void> {
  await import("./google.ts");
  await import("./google-videos.ts");
  await import("./google-images.ts");
  await import("./reverse-image.ts");
  await import("./property-blockshopper.ts");
  await import("./ia-scholar.ts");
  await import("./tapesearch.ts");
  await import("./quodb.ts");
  await import("./people-familytreenow.ts");
  await import("./people-truepeoplesearch.ts");
  await import("./people-fastpeoplesearch.ts");
  await import("./people-obituary-legacy.ts");
  await import("./people-obituary-findagrave.ts");
  await import("./people-obituary-tributearchive.ts");
  await import("./assessor-md.ts");
  await import("./license-md-physicians.ts");
  await import("./court-md.ts");
}
