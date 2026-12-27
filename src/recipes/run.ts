/**
 * Running a refresh recipe, plan section 13.
 *
 * The discipline lives here rather than in each recipe, because it is the part
 * that must not vary: one run, one login attempt, no retries, and any surprise
 * ends the run and asks the owner. The library this was written for locks an
 * account after five failed attempts, so a recipe that retries on its own would
 * lock the owner out of their library card.
 */
import { ARTICLE_MAX_AGE_MS } from "../holds/document.ts";
import type { Page } from "playwright-core";
import { capture as captureMarkers, describe as describeMarkers } from "../keepalive/calibrate.ts";
import { classify, isInterstitial, matchesAnyGlob } from "../challenge/classify.ts";
import { noteCheckTry, takeBackCheckTry, wallProbeStates } from "../challenge/check-gate.ts";
import { passLabel } from "../failing/names.ts";
import type { ResolvedProfile } from "../config/load.ts";
import type { Logger } from "../logging.ts";
import type { Registry } from "../registry/index.ts";
import { SecretError, SecretResolver } from "../secrets/index.ts";
import {
  blankTypedValues,
  blankTypedValuesDeep,
  redactableValues,
  redactingLogger,
  scrub,
  scrubString,
} from "../secrets/redact.ts";
import type { ChallengeKind, KeepaliveResult } from "../store/index.ts";
import { reachOf } from "../policy/reach.ts";
import { trustedEnd, warnWrongEnd, wrongEnd, farthestEnd } from "./pass-end.ts";
import { loginRequired, recipeFor, REDEEMED_WORDS, pressedWords, redactUrl, redeemedFailure, type RefreshResult } from "./index.ts";
import type { BrowseRequest } from "../browse/run.ts";
import { openBackgroundPage } from "../chrome/background-page.ts";
import { isSearchProfile } from "../policy/google-domains.ts";

export const STEP_TIMEOUT_MS = 30_000;
export const RUN_TIMEOUT_MS = 3 * 60_000;

/**
 * Tabs a run left open because it needed the owner. Kept so the next run can
 * close them: by then the owner has either used the page or not, and either
 * way a stale redeem page should not pile up in the profile. Nothing persists
 * this — a restart takes the tabs with it.
 */
const LEFT_FOR_THE_OPERATOR = new Map<string, Page[]>();

export class RefreshNotConfiguredError extends Error {
  constructor(profile: string) {
    super(`profile ${profile} has no refresh block in profiles.yaml`);
    this.name = "RefreshNotConfiguredError";
  }
}

export class RefreshUnavailableError extends Error {
  readonly state: string;

  constructor(profile: string, state: string) {
    super(`profile ${profile} is ${state}`);
    this.name = "RefreshUnavailableError";
    this.state = state;
  }
}

/**
 * Card RF1 (contract multi-node §11.7, §14.1): a pass's refresh is made on the node that holds the profile, past its take-over wait, and nowhere else. Thrown
 * before anything is read, started or typed; `holder` is the node the hold document names (null: none named, or this node's take-over is not over yet).
 */
export class RefreshNotHeldError extends Error {
  readonly holder: string | null;

  constructor(profile: string, holder: string | null) {
    super(holder ? `${profile} is held by ${holder}` : `this node does not hold ${profile} yet (its take-over wait is not over, or its hold document is not read)`);
    this.name = "RefreshNotHeldError";
    this.holder = holder;
  }
}

/** Card JS1b: this machine's config says it makes no renewal of this pass (`refresh.renews_here: false`). Thrown before anything is read, started or typed. */
export class RefreshNotRenewedHereError extends Error {
  constructor(profile: string) {
    super(`${profile}: this pass is not renewed on this machine; it is renewed on the other machine`);
    this.name = "RefreshNotRenewedHereError";
  }
}

export interface RefreshRun {
  profile: string;
  recipe: string;
  ok: boolean;
  result: RefreshResult;
  expires_at: string | null;
  next_at: string | null;
  challenge_id: string | null;
  took_ms: number;
  /** Card LC5: a sign-in that failed on the network and certainly typed nothing ({@link typedNothing}). Absent wherever there is a doubt. */
  untyped?: true;
  /** Card RV3b: the run was ended before its first keystroke because this machine no longer held the profile: nothing was typed, and nothing of the run is recorded. */
  heldBack?: true;
}

export interface RunOptions {
  /** Card RV3b: a sign-in recipe's gate before typing (see `RecipeContext.mayType`); false ends the run, and where nothing was typed yet the run is returned as `heldBack`. */
  beforeTyping?: () => Promise<boolean>;
  resolver?: SecretResolver;
  stepTimeoutMs?: number;
  runTimeoutMs?: number;
  now?: () => number;
  /**
   * M20: the challenge this run is answering.
   *
   * A scheduled refresh has nothing to answer, so a failure raises a challenge
   * and that is right. An autonomous sign-in is *triggered by* a `login`
   * challenge, and a failure that raised another would trigger another
   * attempt — a loop prevented only by the raise-dedupe, which `autoResolve`
   * breaks the moment the recipe's first hop lands on a different path of the
   * same site.
   *
   * So a run that is answering something annotates it instead. **No new
   * challenge means no new trigger**, which removes the loop by construction
   * rather than by a counter — and the owner reads one row saying what was
   * tried and where it stopped, rather than two rows about one lapse.
   */
  respondingTo?: string;
  /**
   * Which recipe to run, when it is not the profile's `refresh` one. M20's
   * sign-in names its own, and the profile may have no `refresh` block at all.
   */
  recipe?: string;
}

/** How long a marker is waited for on the verifying visit, as the keep-alive waits for a signed-out one. */
const EVIDENCE_WAIT_MS = 8_000;

/**
 * Whether the profile is signed in, by its own markers on the page its keep-alive reads; null when it names none (the
 * recipe's proof stands). One visit to that page, which a keep-alive makes anyway.
 */
export async function signInEvidence(
  page: Page,
  profile: Pick<ResolvedProfile, "keepalive" | "login_urls">,
  timeoutMs: number,
): Promise<{ ok: boolean; detail: string } | null> {
  const block = profile.keepalive;
  const signedIn = block?.signed_in_when ?? null;
  const signedOut = block?.signed_out_when ?? null;
  if (!block || (!signedIn && !signedOut)) return null;
  const sees = (selector: string) =>
    page
      .locator(selector)
      .first()
      .waitFor({ state: "visible", timeout: EVIDENCE_WAIT_MS })
      .then(() => true)
      .catch(() => false);
  try {
    await page.goto(block.url, { waitUntil: "domcontentloaded", timeout: timeoutMs });
  } catch (error) {
    return { ok: false, detail: `the page to check it on (${new URL(block.url).host}) did not load: ${(error as Error).message.split("\n")[0]}` };
  }
  if (matchesAnyGlob(profile.login_urls, page.url())) return { ok: false, detail: `the page to check it on sent the visit to a sign-in page (${new URL(page.url()).host}${new URL(page.url()).pathname})` };
  if (signedIn && (await sees(signedIn))) return { ok: true, detail: "the signed-in marker is on the page" };
  if (signedOut) {
    // Gone only counts when the page came: a marker cannot be absent from a page that is not there.
    if (!(await sees(signedOut))) return { ok: true, detail: "the signed-out marker is gone" };
    return { ok: false, detail: "the signed-out marker is still on the page" };
  }
  return { ok: false, detail: "the signed-in marker was not found on the page" };
}

/** A page's URL, or nothing if the page has gone. */
function currentUrl(page: Page): string | undefined {
  try {
    return page.isClosed() ? undefined : page.url();
  } catch {
    return undefined;
  }
}

/** Endings the owner has to act on in the browser, so the tab stays open. */
function needsTheOperator(result: RefreshResult): boolean {
  return !result.ok && (result.reason === "login_required" || result.reason === "blocked");
}

/** Card LC3: how soon the one more run comes after a run that reached nobody, and the words that run's refresh.completed carries. */
export const ONCE_MORE_MS = 15 * 60_000;
export const ONCE_MORE = "the request never left this machine, so nothing is raised and one more run follows in 15 minutes";

/**
 * Card LC3: a stop on a request that certainly reached nobody (`reachOf`: the name was not found, or there was no network). Such a run is made once more
 * soon. If that one ends the same way it is treated as any failure, with its card and the usual margin: a name that fails twice may be the site's own.
 */
/** Card WR1: the run ended without any site having been reached (the line was down: `neverLeft`, or the recipe says no page was opened): it was no look at a wall, so its try is given back. In doubt it counts. */
export function reachedNobody(result: RefreshResult): boolean {
  return !result.ok && (result.notReached === true || neverLeft(result));
}

function neverLeft(result: RefreshResult): boolean {
  return !result.ok && result.reason === "step_failed" && !result.quiet && reachOf(result.detail) === "never_reached";
}

/** Card HO1: how often the hold document is tried before a hand-off, and the wait between two tries; together well under a hold's 115 s. */
export const TELL_TRIES = 3;
export const TELL_AGAIN_MS = 20_000;

/** Card HO1: the usual wait after a run that failed, as the scheduler gives it (`keepalive.every`, else the pass's own margin); never less than a run may take. */
export function waitAfterFailure(profile: ResolvedProfile, runTimeoutMs: number): number {
  if (profile.class !== "subs") return runTimeoutMs;
  return Math.max(profile.keepalive?.every_ms ?? profile.refresh?.margin_ms ?? 0, runTimeoutMs);
}

/**
 * Card HO1 (contract multi-node §14.1): a hand-off is about to draw and spend a one-time code. This node's own row says from now what it would say after a failed
 * run, and the hold document carries it (`nextDue`), so that this node after a restart, or the one that takes over, waits the usual time instead of being due at
 * once. The run's end overwrites it. False when the document could not be written, or this node no longer holds the profile: nothing is drawn then.
 */
export async function beginHandOff(registry: Registry, profile: ResolvedProfile, recipeName: string, waitMs: number, now: () => number, againMs = TELL_AGAIN_MS): Promise<boolean> {
  const at = now();
  const next = new Date(at + waitMs).toISOString();
  registry.store.setKeepalive({ ...registry.store.keepalive(profile.id), profile: profile.id, mode: "recipe", last_at: new Date(at).toISOString(), last_result: "error", next_at: next });
  for (let tried = 1; ; tried++) {
    if (!registry.holds || (await registry.holds.writeNow(profile.id))) {
      registry.record({
        level: "info",
        profile: profile.id,
        type: "refresh.hand_off",
        msg: `${recipeName}: a hand-off begins; should this machine stop before it ends, no machine tries again before ${next}`,
      });
      return true;
    }
    if (tried >= TELL_TRIES) return false;
    await new Promise((resolve) => setTimeout(resolve, againMs));
  }
}

/**
 * Card WR3 (contract multi-node §14.1): a redeem control is about to be pressed. The time is kept and the hold document written with it before anything is pressed, three tries as for
 * a hand-off; false when it could not be told, or this node no longer holds the profile: nothing is pressed then. The next good run, or an end that has moved, clears it.
 */
export async function beginPress(registry: Registry, profile: ResolvedProfile, recipeName: string, now: () => number, againMs = TELL_AGAIN_MS): Promise<boolean> {
  const before = registry.store.redeemPressedAt(profile.id);
  registry.store.setRedeemPressed(profile.id, new Date(now()).toISOString());
  for (let tried = 1; ; tried++) {
    if (!registry.holds || (await registry.holds.writeNow(profile.id))) {
      registry.record({
        level: "info",
        profile: profile.id,
        type: "refresh.redeem_pressed",
        msg: `${recipeName}: a redeem is about to be pressed; until a good run or a moved end says it took, the next run reads the access before it asks for a new code`,
      });
      return true;
    }
    if (tried >= TELL_TRIES) {
      if (before === null) registry.store.clearRedeemPressed(profile.id);
      return false;
    }
    await new Promise((resolve) => setTimeout(resolve, againMs));
  }
}

/** Chrome's words for a page that did not load because of the network, on our side or the site's; or no answer within the time given. */
const NET_FAILED = /\bnet::ERR_(?:NAME_NOT_RESOLVED|NAME_RESOLUTION_FAILED|INTERNET_DISCONNECTED|NETWORK_CHANGED|ADDRESS_UNREACHABLE|TIMED_OUT|EMPTY_RESPONSE|CONNECTION_[A-Z_]+)\b|\bpage\.goto: Timeout \d+ms exceeded/;

/**
 * Card LC5: a sign-in run that failed on a network error before any credential was typed. The proof is not the recipe's word: no site had answered the run's
 * tab with anything (`answered`), so there never was a page with a box to type in, and the run opened no other tab. In doubt, no.
 */
export function typedNothing(result: RefreshResult, answered: boolean, tabs: number): boolean {
  return !result.ok && result.reason === "step_failed" && !answered && tabs <= 1 && NET_FAILED.test(result.detail);
}

/** A failure that is not a login wall is still something the owner must see. */
/** Card RA1: an address in an event's words without its query string (a one-time token may be in it), and without a fragment. */
export function withoutQueries(text: string): string {
  return text.replace(/(https?:\/\/[^\s?#)'"]+)[?#][^\s)'"]*/g, "$1");
}

function kindOf(result: RefreshResult): ChallengeKind {
  if (result.ok) return "unknown";
  if (result.reason === "login_required") return "login";
  if (result.reason === "blocked") return result.kind ?? "unknown";
  return "unknown";
}

function resultOf(result: RefreshResult): KeepaliveResult {
  if (result.ok) return "ok";
  return result.reason === "login_required" ? "login_required" : "error";
}

/**
 * A refresh types into a page, which is the single most expensive moment for
 * the daemon's Chrome to take the keyboard: whatever the owner is writing
 * goes into a form on a subscription site. So the whole run happens inside the
 * focus guard, M13.
 */
export async function runRefresh(
  registry: Registry,
  profile: ResolvedProfile,
  logger: Logger,
  options: RunOptions = {},
): Promise<RefreshRun> {
  // Card RF1: the scheduler's own test (`useBlocked`), asked of every refresh recipe, whoever starts it. A sign-in recipe (`options.recipe`) has its own
  // rule (`#holdAllowsSignIn`) and is not asked here: the owner's first sign-in on a node that does not hold the profile still runs.
  const holds = registry.holds;
  if (!options.recipe && profile.class === "subs" && profile.refresh && !profile.refresh.renews_here) throw new RefreshNotRenewedHereError(profile.id);
  if (!options.recipe && profile.class === "subs" && profile.refresh && holds?.useBlocked(profile.id)) {
    throw new RefreshNotHeldError(profile.id, holds.peerHolds(profile.id) ? holds.holder(profile.id) : null);
  }
  return registry.guardFocus(`refresh ${profile.id}`, profile.id, () =>
    runRefreshInner(registry, profile, logger, options),
  );
}

async function runRefreshInner(
  registry: Registry,
  profile: ResolvedProfile,
  logger: Logger,
  options: RunOptions = {},
): Promise<RefreshRun> {
  const wanted = options.recipe ?? (profile.class === "subs" ? profile.refresh?.recipe : undefined);
  if (profile.class !== "subs" || !wanted) {
    throw new RefreshNotConfiguredError(profile.id);
  }

  const recipe = recipeFor(wanted);
  if (!recipe) {
    throw new RefreshNotConfiguredError(`${profile.id}: no recipe named "${wanted}"`);
  }

  /**
   * A sleeping profile is started rather than refused, M21. A recipe run is
   * scheduled work: skipping it because the profile was asleep would let an
   * entitlement lapse for the sake of the memory, which is the wrong trade.
   */
  /**
   * Is this the profile's first visit since its Chrome started or woke (card y3, plan 869727b)? Read before
   * `ensureAwake`, which changes both answers, as the keep-alive reads its own. Any page loaded since the start —
   * a keep-alive, a read, a recipe — could have re-established a session, so only a Chrome that has loaded nothing
   * yet makes a run's result evidence about the session that survived the stop.
   */
  const firstVisit = registry.isSleeping(profile.id) || !registry.navigatedSinceStart(profile.id);
  const after = registry.isSleeping(profile.id) ? "sleep" : registry.startedAfter(profile.id);
  await registry.ensureAwake(profile.id);
  const supervisor = registry.supervisor(profile.id);
  const browser = supervisor?.browser;
  if (!supervisor || !browser) {
    throw new RefreshUnavailableError(profile.id, supervisor?.state ?? "stopped");
  }

  const now = options.now ?? Date.now;
  const startedAt = now();
  // Card WR1: a run of the pass's own refresh, scheduled or pressed by hand, is the ladder's try of any wall of this node's own that stands on the profile.
  // Card WR1: noted at the start; given back below when the run never reached the site (in doubt it counts).
  const triesBefore = options.recipe ? [] : wallProbeStates(registry, profile.id);
  const wallTry = !options.recipe && noteCheckTry(registry, profile.id, startedAt);
  // Values live here and nowhere else, for the length of this run.
  const secrets: Record<string, string> = {};
  const runLogger = redactingLogger(logger.child({ profile: profile.id }), () => secrets);

  // Which step the recipe last announced through `context.step`. When something
  // throws, this is the difference between "the run failed" and "the sign-in
  // failed". A recipe that never announces one leaves it at "run", which is the
  // shape of a bug rather than a shape to design around.
  let lastStep = "run";

  let result: RefreshResult;
  // Read in the finally, where TypeScript cannot see that `result` is assigned.
  let leaveTabsOpen = false;
  try {
    const resolver = options.resolver ?? new SecretResolver();
    Object.assign(
      secrets,
      await resolver.resolveAll(profile.secrets, new Set(recipe.optionalSecrets ?? [])),
    );

    for (const name of recipe.requiredSecrets ?? []) {
      if (!secrets[name]) {
        throw new SecretError(
          profile.secrets[name] ?? name,
          `the ${recipe.name} recipe needs a "${name}" secret, and profiles.yaml does not name one`,
        );
      }
    }
  } catch (error) {
    // A missing Keychain item is not a site problem, and the owner needs to
    // be told exactly which one and how to add it.
    result = {
      ok: false,
      reason: "step_failed",
      step: "secrets",
      detail:
        error instanceof SecretError ? error.message : `could not read secrets: ${(error as Error).message}`,
    };
    return finish(registry, profile, recipe.name, result, startedAt, now, runLogger, options.respondingTo, firstVisit ? after : null);
  }

  const context = browser.contexts()[0] ?? (await browser.newContext());

  // A tab a previous run left for the owner is, by the time another run
  // starts, either used or stale. Closing it here is what keeps a profile that
  // has asked for a hand a few times from filling up with redeem pages.
  for (const stale of LEFT_FOR_THE_OPERATOR.get(profile.id) ?? []) {
    if (!stale.isClosed()) await stale.close().catch(() => {});
  }
  LEFT_FOR_THE_OPERATOR.delete(profile.id);

  // Anything open before the run belongs to the owner; anything the run
  // leaves open is the run's to account for, including a tab a link opened.
  const alreadyOpen = new Set(context.pages());
  const previousState = registry.store.keepalive(profile.id);
  const lastRun = registry.store.queryEvents({ profile: profile.id, type: "refresh.completed", limit: 1 })[0];
  const page = await openBackgroundPage(browser, context);
  // Tell the watch this tab is the run's, so it enforces and counts but leaves
  // the classifying to the recipe. Not being able to work out the target id is
  // not worth failing a run over; it only means the watch stays talkative.
  let ownedTargetId: string | null = null;
  try {
    const session = await context.newCDPSession(page);
    const info = (await session.send("Target.getTargetInfo")) as {
      targetInfo?: { targetId?: string };
    };
    ownedTargetId = info.targetInfo?.targetId ?? null;
    await session.detach().catch(() => {});
    if (ownedTargetId) registry.ownTarget(profile.id, ownedTargetId);
  } catch (error) {
    runLogger.debug({ err: error }, "could not claim the run's tab from the watch");
  }

  // Card LC3: whether any site answered the run's tab at all; until one has, no page was there to type on.
  let answered = false;
  page.on("response", () => {
    answered = true;
  });
  let onceMore = false;
  let untyped = false;
  // Card RV3b: whether the gate let a first keystroke through, and whether it ended the run before any.
  let allowedTyping = false;
  let heldBack = false;
  // Card HO1: a hand-off was announced in this run, so its end is told at once too.
  let handedOff = false;
  // Card WR1: the end a redemption made, said by the recipe the moment the site said so; a run that ends any other way than a success carries it.
  let redeemedEnd: string | null = null;
  // Card WR1: the run has ended (its result is being written, or was): a recipe that goes on after the time limit types nothing more, and a redemption it still says is written by the hook itself.
  let runEnded = false;
  // Card WR3: a redeem was begun in this run (told before the press); a run that ends without a good result then says so in its words.
  let pressedInRun = false;
  // Card WR3: the hold document was written with a mark in this run (it is written again at the end, whether the mark stands or was taken back), and the mark that stood before it.
  let pressTold = false;
  let markBefore: string | null = null;
  let settled = false;

  try {
    result = await Promise.race([
      recipe.run({
        page,
        params: options.recipe ? (profile.sign_in?.params ?? {}) : (profile.refresh?.params ?? {}),
        secrets,
        classify: (snapshot) => classify(snapshot, { class: "subs", login_urls: profile.login_urls }),
        logger: runLogger,
        step: (name: string) => {
          if (name) lastStep = name;
        },
        focusStolen: (detail: string) => {
          // Through the same redaction as everything else that gets written
          // down: the detail is built from lengths, and that should stay true
          // by construction rather than by everyone remembering.
          const safe = blankTypedValues(scrubString(detail, redactableValues(secrets)));
          registry.record({
            level: "warn",
            profile: profile.id,
            type: "input.focus_stolen",
            msg: `${safe} — something typed into this profile's window while a run was using it`,
          });
        },
        stepTimeoutMs: options.stepTimeoutMs ?? STEP_TIMEOUT_MS,
        ...(options.beforeTyping
          ? {
              mayType: async () => {
                if (await options.beforeTyping!()) return (allowedTyping = true);
                heldBack = !allowedTyping;
                return false;
              },
            }
          : {}),
        previous: {
          // Card WR1 (repair 13): the recipe is handed ends that can be true; a wrong one in the row would otherwise renew itself (bcpl says the end it was given again after a good check).
          expires_at: trustedEnd(profile, previousState.expires_at, now()),
          last_at: previousState.last_at,
          hold: (() => {
            const held = registry.store.refreshHold(profile.id);
            return { ...held, expires_at: trustedEnd(profile, held.expires_at, now()) };
          })(),
          redeemPressedAt: registry.store.redeemPressedAt(profile.id),
        },
        ...(registry.browse ? { browse: (request: BrowseRequest) => registry.browse!.run(request) } : {}),
        // Not a sign-in recipe's: it says nothing of the pass, and the owner's first sign-in runs on a node that does not hold the profile.
        ...(options.recipe
          ? {}
          : {
              beginsHandOff: () => {
                handedOff = true;
                return beginHandOff(registry, profile, recipe.name, waitAfterFailure(profile, options.runTimeoutMs ?? recipe.runTimeoutMs ?? RUN_TIMEOUT_MS), now);
              },
            }),
        ...(options.recipe
          ? {}
          : {
              redeemed: (endsAt: string) => {
                redeemedEnd = endsAt;
                if (settled) void redeemedLate(registry, profile, recipe.name, endsAt, now, runLogger, handedOff);
              },
              ended: () => runEnded,
              pressing: () => {
                pressedInRun = true;
                pressTold = true;
                markBefore = registry.store.redeemPressedAt(profile.id);
                return beginPress(registry, profile, recipe.name, now);
              },
              unpressed: () => {
                if (markBefore === null) registry.store.clearRedeemPressed(profile.id);
                pressedInRun = false;
              },
            }),
        carriedArticle: () => registry.store.refreshArticle(profile.id, Date.now() - ARTICLE_MAX_AGE_MS)?.url ?? null,
        frontPageLinks: (source: string) => {
          const day = registry.store.frontPageIndexDays(source).at(-1);
          return day ? registry.store.frontPageLinks(source, day) : [];
        },
      }),
      new Promise<RefreshResult>((resolve) =>
        setTimeout(
          () =>
            resolve({
              ok: false,
              reason: "step_failed",
              step: "run",
              detail: `the recipe did not finish within ${(options.runTimeoutMs ?? recipe.runTimeoutMs ?? RUN_TIMEOUT_MS) / 1000}s`,
            }),
          options.runTimeoutMs ?? recipe.runTimeoutMs ?? RUN_TIMEOUT_MS,
        ).unref?.(),
      ),
    ]);
    leaveTabsOpen = needsTheOperator(result) && !heldBack;

    /**
     * A sign-in that answers a challenge closes it only on evidence (plan 6 December 2026).
     *
     * The condenast recipe answered "no select-account page, nothing pressed" with `ok`, and the run closed wired's open
     * `login` challenge as "cleared by a successful refresh": the lapse was not fixed and nobody was told. A recipe's own
     * success is its word that it did what it meant to; it is not that the profile is signed in. Where the profile
     * names a marker for it, the page the keep-alive reads says which: the signed-in marker is on it, or the signed-out
     * marker is not. A profile with neither keeps what the recipe proved for itself.
     */
    if (result.ok && options.recipe && options.respondingTo && !result.asFound && !page.isClosed()) {
      const verdict = await signInEvidence(page, profile, options.stepTimeoutMs ?? STEP_TIMEOUT_MS);
      if (verdict && !verdict.ok) {
        result = loginRequired("verify", `${result.detail}; but ${verdict.detail}. The sign-in did not take; finish it in the live view.`, currentUrl(page));
        leaveTabsOpen = true;
      }
    }

    /**
     * And, if this profile has no signed-in marker yet, what one might be, M21.
     *
     * On the page the recipe ended on, which is the only page a recipe profile
     * ever offers: its keep-alive is `mode: recipe`, so it goes through
     * `runRefresh` and never through `runKeepalive`, where the candidate read
     * lives. I told the manager pgcmls needed nothing from me and that its read
     * would happen on the next tick. It would not have. Nothing in this path
     * read anything, and the 17th would have come and gone with no candidates
     * and no sign that any were missing.
     *
     * No extra visit: this is the page that is already open, after the run that
     * was going to happen anyway.
     */
    // Never on the Google search profile (card G2): the same rule as recordsCandidates.
    if (profile.class === "subs" && !profile.keepalive?.signed_in_when && !isSearchProfile(profile) && !page.isClosed()) {
      const found = await captureMarkers({
        url: () => page.url(),
        evaluate: (script: string) => page.evaluate(script),
        count: (selector: string) => page.locator(selector).count(),
      }).catch(() => null);
      if (found) {
        registry.record({
          level: "info",
          profile: profile.id,
          type: "keepalive.candidates",
          msg: describeMarkers(found, profile.id),
        });
      }
    }
  } catch (error) {
    // Something threw. That is still a page the owner can look at, and
    // losing it costs them the one thing that would show what happened — so a
    // throw is treated like any other stop: the tab stays, and the result says
    // which step it was in and where it was.
    result = {
      ok: false,
      reason: "step_failed",
      step: lastStep,
      detail: (error as Error).message,
      url: redactUrl(currentUrl(page)),
    };
    leaveTabsOpen = true;
  } finally {
    runEnded = true;
    if (result! && !answered && !options.recipe && !options.respondingTo && neverLeft(result) && !lastRun?.msg.includes(ONCE_MORE)) {
      onceMore = true;
      leaveTabsOpen = false;
      result = { ...result, detail: `${result.detail}; ${ONCE_MORE}` };
    }
    // Card LC5: read before the result is redacted, and before the tabs are closed.
    if (result! && options.recipe && options.respondingTo) {
      untyped = typedNothing(result, answered, context.pages().filter((open) => !alreadyOpen.has(open)).length);
    }
    // A result is written to the store, shown on the dashboard and returned by
    // the API, and it is not written by the redacting logger. It can carry a
    // secret without anyone meaning it to: run 7 failed on a `fill` timeout,
    // and Playwright quotes the call it gave up on, argument included. So the
    // result goes through the same redaction as everything the logger writes,
    // while the values are still here to redact with.
    if (result!) {
      result = scrub(result, redactableValues(secrets)) as RefreshResult;
      // And blank anything quoted as typed, whether or not we knew it was a
      // secret. A library's generated one-time code was never in .env.
      result = blankTypedValuesDeep(result) as RefreshResult;
    }

    // Wipe before the tabs, so a screenshot of a hung close cannot catch them.
    for (const key of Object.keys(secrets)) delete secrets[key];
    // The run is over, so the watch goes back to treating the tab normally:
    // when the owner signs in on it, that clean navigation is what resolves
    // the challenge.
    if (ownedTargetId) registry.releaseTarget(profile.id, ownedTargetId);

    // A run that ends by asking for a hand leaves the page open to be given
    // one. That is what a challenge is for: the live view opens on the tab the
    // pending challenge names, and closing it would throw away the one page the
    // owner needs. Every other ending closes what the run opened.
    const opened = context.pages().filter((open) => !alreadyOpen.has(open));
    if (leaveTabsOpen) LEFT_FOR_THE_OPERATOR.set(profile.id, opened);
    else for (const open of opened) await open.close().catch(() => {});
  }

  // Card RV3b: ended before anything was typed, because the hold went: no record of a run, no failure to answer for, no tab left.
  if (heldBack) return { profile: profile.id, recipe: recipe.name, ok: false, result, expires_at: null, next_at: null, challenge_id: null, took_ms: now() - startedAt, heldBack: true };
  // Card WR1: a throw or the time limit after the redemption leaves no result of the recipe's own: the end is carried all the same.
  if (redeemedEnd && !result.ok) result = redeemedFailure(result, redeemedEnd, profile.id);
  if (pressedInRun && !result.ok) result = pressedWords(result, true);
  // No `await` between reading `redeemedEnd` and `settled = true` and `finish` (which stays synchronous): a success answer comes either before these lines and is carried, or after them and goes to `redeemedLate`.
  settled = true;
  if (wallTry && reachedNobody(result)) takeBackCheckTry(registry, triesBefore);
  const run = await finish(registry, profile, recipe.name, result, startedAt, now, runLogger, options.respondingTo, firstVisit ? after : null, onceMore, Boolean(options.recipe), wallTry);
  // Card HO1: how it ended is not left to the next renewal (up to 40 s): a good run above all, or a taker would draw a second code when the wait is over.
  if (handedOff || pressTold) await registry.holds?.writeNow(profile.id).catch(() => false);
  return untyped ? { ...run, untyped } : run;
}

/**
 * Whether a quiet stop's notification is due: none with its title since the lapse began, the lapse being the runs since
 * the last refresh that ended without `during` in its words. Read before this run's own refresh.completed is recorded.
 * Not in quiet hours: nothing is recorded then, so the next run in the lapse asks again.
 */
function oncePerLapseDue(registry: Registry, profileId: string, note: { title: string; during: string }): boolean {
  if (registry.quietUntil) return false;
  const began = registry.store.queryEvents({ profile: profileId, type: "refresh.completed", limit: 500 }).find((event) => !event.msg.includes(note.during))?.at ?? "";
  const told = [...registry.store.queryEvents({ profile: profileId, type: "notify.sent", limit: 100 }), ...registry.store.queryEvents({ profile: profileId, type: "notify.suppressed", limit: 100 })]
    .filter((event) => event.msg === note.title)
    .some((event) => event.at > began);
  return !told;
}

/**
 * Card WR1: once per redemption (`notice_told`, kept where a restart and a take-over find it), in plain words: the pass was probably renewed, the check that it took
 * could not be made, nothing to do now, and when onebrowser looks again.
 */
function tellRedeemed(registry: Registry, profile: ResolvedProfile, endsAt: string, nextAt: string | null, at: number): void {
  const subject = `redeemed:${profile.id}:${endsAt}`;
  if (registry.store.noticesTold().has(subject)) return;
  const label = passLabel(profile.class === "subs" ? (profile.refresh?.recipe ?? "") : "", profile.id, registry.config);
  void (async () => {
    if (await registry.quietBeforeNotice()) return;
    const sent = await registry.notify(profile.id, {
      title: "onebrowser: a pass was probably renewed",
      body: `${label}: the library's code was redeemed in your Chrome, but onebrowser could not check that it took. The pass is probably renewed until ${endsAt}. Nothing to do now${nextAt ? `; it looks again about ${nextAt}` : ""}.`,
      url: registry.dashboardUrl,
    });
    if (sent === "sent") registry.store.noteNoticeTold(subject, new Date(at));
  })();
}

/**
 * Card WR1: the recipe said the code was redeemed after the run had ended (the time limit won the race and `finish` has run). The run's own failure stands as it was written;
 * the end the redemption made is written here, by the hook itself: the row's end (only ever later), the hold document's, one event line, and the notice.
 */
async function redeemedLate(registry: Registry, profile: ResolvedProfile, recipeName: string, endsAt: string, now: () => number, logger: ReturnType<typeof redactingLogger>, writeDocument: boolean): Promise<void> {
  const previous = registry.store.keepalive(profile.id);
  const beyondLate = farthestEnd(profile, now());
  registry.store.setKeepalive({ ...previous, profile: profile.id, mode: "recipe", expires_at: laterOf(trustedEnd(profile, previous.expires_at, now()), endsAt) });
  registry.store.raiseRefreshEnd(profile.id, endsAt, beyondLate === null ? null : new Date(beyondLate).toISOString());
  registry.store.clearRedeemPressed(profile.id);
  if (!registry.store.refreshHold(profile.id).ran_at) logger.warn("the pass's end was moved by a redemption, and this node knows no good run of the pass, so another node is not told of it");
  registry.record({
    level: "warn",
    profile: profile.id,
    type: "refresh.redeemed_late",
    msg: `${recipeName}: the library's code was redeemed after the run had ended; ${REDEEMED_WORDS} ${profile.id}; the pass's end is moved to ${endsAt}`,
  });
  tellRedeemed(registry, profile, endsAt, previous.next_at, now());
  if (writeDocument) await registry.holds?.writeNow(profile.id).catch((error) => logger.warn({ err: error }, "could not write the hold document after a late redemption"));
}

const endStillAhead = (a: string | null | undefined, b: string | null | undefined, at: number): string | null => {
  const known = laterOf(a, b);
  return known !== null && Date.parse(known) > at ? known : null;
};

const laterOf = (a: string | null | undefined, b: string | null | undefined): string | null => {
  const times = [a, b].filter((t): t is string => typeof t === "string" && Number.isFinite(Date.parse(t)));
  return times.length === 0 ? (a ?? null) : times.reduce((x, y) => (Date.parse(y) > Date.parse(x) ? y : x));
};

function finish(
  registry: Registry,
  profile: ResolvedProfile,
  recipeName: string,
  result: RefreshResult,
  startedAt: number,
  now: () => number,
  logger: ReturnType<typeof redactingLogger>,
  /** M20: the challenge this run answers, if it is answering one. */
  respondingTo?: string,
  /** What the profile's Chrome came back from when this run was its first visit since; null when it was not. */
  firstVisitAfter: string | null = null,
  /** Card LC3: the run reached nobody (`neverLeft`): nothing is raised, and one more run comes in ONCE_MORE_MS. */
  onceMore = false,
  /** Card RF1: this run is a sign-in recipe's (`options.recipe`), not the pass's own refresh. */
  signIn = false,
  /** Card WR1: a wall of this node's own stood when the run began: a wall it meets again is the ladder's try, not news to the breaker. */
  wallTry = false,
): RefreshRun {
  const at = now();
  const tookMs = at - startedAt;
  const previous = registry.store.keepalive(profile.id);
  // Card WR1 (repair 12): an end that cannot be true is not kept against a nearer one (what the site said in this very run is written as it is, and warned about once).
  const farthest = farthestEnd(profile, at);
  const beyond = farthest === null ? null : new Date(farthest).toISOString();
  const trusted = (end: string | null | undefined) => trustedEnd(profile, end, at);
  const expiresAt = result.ok ? (result.expires_at ?? null) : null;
  if (expiresAt !== null && wrongEnd(profile, expiresAt, at)) warnWrongEnd(registry, profile.id, expiresAt, "said by the site", at);
  // Card WR1 (repair 13): the next run is planned from an end that can be true; with none, `nextRunAt` goes by its recheck or its fallback. The row keeps what the site said.
  const planned = nextRunAt(profile, trusted(expiresAt), previous.next_at, at, result.ok, result.ok ? result.recheck_in_ms : undefined, trusted(previous.expires_at));
  const soon = new Date(at + ONCE_MORE_MS).toISOString();
  const nextAt = onceMore && (planned === null || planned > soon) ? soon : planned;

  registry.store.setKeepalive({
    profile: profile.id,
    mode: "recipe",
    last_at: new Date(at).toISOString(),
    last_result: resultOf(result),
    next_at: nextAt,
    // Card WR1: a failure after a redemption carries the end it made, and no other failure moves the end.
    // Card WR1: a good run that says no end (the access holds, its end not known) does not erase a later end known here that is still ahead (a redemption's, the other node's).
    expires_at: expiresAt ?? (result.ok ? endStillAhead(trusted(previous.expires_at), trusted(registry.store.refreshHold(profile.id).expires_at), at) : laterOf(trusted(previous.expires_at), result.redeemed?.expires_at)),
  });
  if (!result.ok && result.redeemed) registry.store.raiseRefreshEnd(profile.id, result.redeemed.expires_at, beyond);
  if (!result.ok && result.redeemed && !registry.store.refreshHold(profile.id).ran_at) logger.warn("the pass's end was moved by a redemption, and this node knows no good run of the pass, so another node is not told of it");
  if (!result.ok && result.beginsHold === "local") {
    // Card RF1: about this node's own session; it stays here.
    registry.store.setLocalRefreshHold(profile.id, new Date(at).toISOString(), laterOf(trusted(registry.store.refreshHold(profile.id).expires_at), trusted(previous.expires_at)));
  } else if (!result.ok && result.beginsHold) {
    registry.store.setRefreshHold(profile.id, { held_since: new Date(at).toISOString() });
    const known = registry.store.refreshHold(profile.id);
    if (!known.ran_at || !known.next_due) logger.warn("the renewal is held, and this node knows no good run of the pass, so another node is not told of the hold");
  }
  // Card RF1: a good run of the pass's refresh made on this node ends this node's own hold. A good run adopted from another node does not (it is not this session's), and
  // a good sign-in recipe says nothing of whether this node's WSJ session carries the pass.
  // Card WR1: a failure that carries `redeemed` is no good run and ends none.
  if (result.ok && !signIn) registry.store.clearLocalRefreshHold(profile.id);
  // Card WR3: a good run of the pass, or a failure that moved the end (the redemption is known), says the press took: nothing is left to wonder about.
  if ((result.ok && !signIn) || (!result.ok && result.redeemed)) registry.store.clearRedeemPressed(profile.id);
  // Told only where the confirming read did not come through: a teaser read after the fresh sign-in (`beginsHold`) is its own, held stop with its own notice, and "could not check" would be untrue of it.
  if (!result.ok && result.redeemed && !result.beginsHold) tellRedeemed(registry, profile, result.redeemed.expires_at, nextAt, at);

  let challengeId: string | null = null;
  if (result.ok) {
    // Card V7: a session of this profile works on this node.
    registry.store.noteFirstSignIn(profile.id, "worked", new Date(at));
    // A run that walked the whole sequence and came back with an expiry is
    // proof the profile's session state is good, which is exactly what an open
    // challenge on it was asking about. Nothing else closes these honestly: the
    // owner's sign-in leaves no trace of its own, and a challenge nobody
    // clears sits in attention until maintenance calls it abandoned.
    for (const open of registry.store.openChallenges(profile.id)) {
      registry.resolveChallengeAs(open.id, "auto", "cleared by a successful refresh");
    }
  }
  if (!result.ok && respondingTo) {
    /**
     * M20: this run was answering a challenge, so it says what it found on
     * that one rather than raising another. See `RunOptions.respondingTo` —
     * no new challenge means no new trigger.
     *
     * The title is what the owner reads in the attention row, so it carries
     * the recipe's own words about which wall it hit. That distinction is the
     * point: a verification code, a passkey, a bot check and a wrong password
     * want opposite things from them, and the fourth is the one most likely to
     * be mistaken for a wall.
     */
    registry.store.retitleChallenge(respondingTo, `${recipeName}: ${withoutQueries(result.detail)}`);
    /**
     * And onto the attempt record, which is the copy that outlives the
     * challenge.
     *
     * Without this, `#attemptSignIn`'s "outcome is still `attempted`" branch —
     * written for a daemon that died mid-run — was the path **every** ordinary
     * failure took, so the card read "the attempt ended without saying why"
     * while the challenge beside it carried the real reason. Once the abandon
     * timer retires that challenge, the only surviving record of why the
     * attempt stopped was the one that said it did not know.
     */
    // Card RA1: an attempt that ended at a check is not re-armed by `.env`'s time or a recipe change; only the owner's own sign-in or look ends it.
    if (!result.ok && (result.check === true || result.reason === "blocked")) registry.store.noteSignInCheck(profile.id, result.detail);
    else registry.store.noteSignInFailure(profile.id, result.detail);
    registry.record({
      level: "warn",
      profile: profile.id,
      type: "challenge.sign_in_failed",
      msg: `${recipeName} stopped at ${result.step}: ${withoutQueries(result.detail)}`,
    });
    challengeId = respondingTo;
    logger.warn({ step: result.step, reason: result.reason }, "sign-in attempt failed");
  } else if (!result.ok && onceMore) {
    // Nobody can act on our own line being down, and no site was asked: no card and no notice.
    registry.record({
      level: "warn",
      profile: profile.id,
      type: "refresh.unraised",
      msg: `${recipeName} stopped at ${result.step}: ${withoutQueries(result.detail)}`,
    });
    logger.warn({ step: result.step, reason: result.reason }, "refresh run reached nobody; one more run soon");
  } else if (!result.ok && result.quiet) {
    // The site's own failure, with nothing for the owner to sign in to: named, counted by its event, not raised.
    registry.record({
      level: "warn",
      profile: profile.id,
      type: "refresh.unraised",
      msg: `${recipeName} stopped at ${result.step}: ${withoutQueries(result.detail)}; not raised, since there is nothing to sign in to`,
    });
    logger.warn({ step: result.step, reason: result.reason }, "refresh run failed on the site's side; not raised");
    if (result.notifyOnce && oncePerLapseDue(registry, profile.id, result.notifyOnce)) {
      const { title, body } = result.notifyOnce;
      const tell = (): void => void registry.notify(profile.id, { title, body, url: registry.config.daemon.dashboard_url });
      // Card QM1: where another machine may have been told to be quiet, that is asked first; held back then, the next such run asks again.
      if (registry.quietPeers) void registry.quietBeforeNotice().then((quiet) => (quiet ? undefined : tell()));
      else tell();
    }
  } else if (!result.ok) {
    // Section 13: any failure ends the run, raises a challenge, and waits for
    // the schedule or the owner. There is no second attempt.
    const kind = kindOf(result);
    const raise = {
      profile: profile.id,
      kind,
      // The page it gave up on, already redacted of gift codes by the helpers.
      // The live view opens on the tab the pending challenge names.
      url: result.url ?? "",
      title: `${recipeName} stopped at ${result.step}`,
      reason: `${result.reason} at step "${result.step}": ${withoutQueries(result.detail)}`,
      during: "refresh" as const,
    };
    // A captcha or a rate limit met during a refresh is an interstitial like
    // any other, and the breaker should hear about it.
    const challenge = isInterstitial(kind)
      ? registry.recordInterstitial({ ...raise, probe: wallTry && registry.openWallFor(profile.id, kind, raise.url) !== undefined }).challenge
      : registry.raiseChallenge(raise);
    challengeId = challenge.id;
    logger.warn({ step: result.step, reason: result.reason }, "refresh run failed");
  } else {
    logger.info({ expires_at: expiresAt }, "refresh run succeeded");
  }

  /**
   * The sleep-and-wake check, passed by a recipe (card y3, plan 869727b). A run that signed in to nothing and found
   * its access working, on the first visit since the Chrome started or woke, has shown what the keep-alive's marker
   * shows: the session came back from a dead process. bcpl has no keep-alive, so this is the only way it can earn
   * `verified`; on 10 November the 20:47Z run found the pass holding after the 15:37Z restart dropped its 11
   * session cookies. A run that fails on that first visit clears it, as a keep-alive that answers other than ok does.
   */
  if (firstVisitAfter !== null && result.ok && result.asFound) {
    registry.store.recordSleepVerified(profile.id, new Date(at));
    registry.record({
      level: "info",
      profile: profile.id,
      type: "profile.sleep_verified",
      msg:
        `${recipeName} found its access working on the first visit after a ${firstVisitAfter}, signing in to nothing; ` +
        "the session survives a dead process, so sleeping is safe for this profile",
    });
  } else if (firstVisitAfter !== null && !result.ok) {
    registry.store.clearSleepVerified(profile.id);
  }

  registry.record({
    level: result.ok ? "info" : "warn",
    profile: profile.id,
    type: "refresh.completed",
    msg: result.ok
      ? `${recipeName}: ${result.detail}${expiresAt ? `, expires ${expiresAt}` : ""} (${tookMs}ms)`
      : `${recipeName} stopped at ${result.step}: ${withoutQueries(result.detail)} (${tookMs}ms)`,
  });

  return {
    profile: profile.id,
    recipe: recipeName,
    ok: result.ok,
    result,
    expires_at: expiresAt,
    next_at: nextAt,
    challenge_id: challengeId,
    took_ms: tookMs,
  };
}

/**
 * Section 13: when the recipe reports an expiry, the next run is that expiry
 * minus the margin. A run that succeeded without one falls back to
 * `refresh.fallback_every`, then to `keepalive.every`.
 *
 * A successful run that reports an expiry already inside the margin, and no
 * later than the one it found, renewed nothing (card r1, plan 01d7d55): it is
 * next run at the sooner of the expiry plus a minute and its own recheck (or
 * the fallback), never a minute on. On 12 November bcpl-wsj, finding its pass
 * holding inside a 6 h margin, read a WSJ article every two minutes. A run that
 * reports a later expiry renewed, and keeps the minute's floor.
 *
 * A failed run with neither leaves the schedule alone: keeping a future
 * schedule is better than inventing one, and a profile with no schedule at all
 * waits for the owner, which is what the failure discipline says.
 */
export function nextRunAt(
  profile: ResolvedProfile,
  expiresAt: string | null,
  previousNextAt: string | null,
  at: number,
  succeeded = false,
  /** A successful run's own "look again this soon", when it had no expiry to report. */
  recheckInMs?: number,
  /** The expiry the run found, from the previous run: one reported no later renewed nothing. */
  previousExpiresAt: string | null = null,
): string | null {
  if (profile.class !== "subs") return null;

  if (expiresAt && profile.refresh) {
    const due = new Date(expiresAt).getTime() - profile.refresh.margin_ms;
    // A run's own "look again this soon" comes first when it is sooner (bcpl-wsj checks its 72 h pass every 6 h).
    const sooner = succeeded && recheckInMs && recheckInMs > 0 ? Math.min(due, at + recheckInMs) : due;
    const expires = new Date(expiresAt).getTime();
    // Inside the margin with nothing renewed: look again when asked (or at the fallback), or a minute after the
    // expiry, whichever is sooner; an expiry already past is no reason to come sooner than asked (plan b155a89).
    if (succeeded && due <= at && previousExpiresAt !== null && expires <= new Date(previousExpiresAt).getTime()) {
      const asked = at + (recheckInMs && recheckInMs > 0 ? recheckInMs : profile.refresh.fallback_every_ms);
      const after = expires + 60_000;
      return new Date(expires > at ? Math.max(Math.min(after, asked), at + 60_000) : asked).toISOString();
    }
    // An expiry already inside the margin means run again soon, not in the past.
    return new Date(Math.max(sooner, at + 60_000)).toISOString();
  }

  // A run that found the access already active, of unknown end, says when to look again.
  if (succeeded && profile.refresh && recheckInMs && recheckInMs > 0) {
    return new Date(at + recheckInMs).toISOString();
  }

  // A run that worked but could not read an expiry still has to come back. The
  // access it just earned has a life whether or not the page said so.
  if (succeeded && profile.refresh) {
    return new Date(at + profile.refresh.fallback_every_ms).toISOString();
  }

  if (profile.keepalive) return new Date(at + profile.keepalive.every_ms).toISOString();

  if (previousNextAt && new Date(previousNextAt).getTime() > at) return previousNextAt;
  return null;
}
