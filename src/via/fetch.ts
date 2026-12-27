/**
 * Fetching one page through a profile and handing back something readable,
 * plan section 14 (M11).
 *
 * The mini is the real client. It opens the URL in the profile's Chrome, lets
 * it render, rewrites the rendered DOM so every reference comes back through
 * `/via/`, and serves that. One document is one navigation, so it counts
 * against pacing and the breaker exactly like a search does — the plan is
 * explicit about that, and it is what keeps this from being a way around the
 * rules the rest of the daemon follows.
 */
import { classify, factsOf, isInterstitial } from "../challenge/classify.ts";
import { decideNavigation, NO_DAEMON_ORIGIN } from "../policy/enforce.ts";
import { isSearchProfile, SEARCH_PROFILE_PRIVATE } from "../policy/google-domains.ts";
import { acquireAll, HeldElsewhereError, PacedError } from "../policy/pacing.ts";
import { onBreakerTrip } from "../api/search.ts";
import { HANDED_OFF_REASON, type Registry } from "../registry/index.ts";
import type { ResolvedProfile } from "../config/load.ts";
import { rewriteDocument, banner } from "./rewrite.ts";
import { describePrune, readerDocument, readerExpression, readerVerdict, type ReaderExtraction } from "./reader.ts";
import { refuse, refuseAddress, refusalReason } from "./guard.ts";
import { openBackgroundPage } from "../chrome/background-page.ts";
import { bitsinPrintDocument, publishedDay, sanitiseExpression, stripSourceUrl, type BitsinImage } from "./bitsin.ts";
import { printForBitsin } from "./print.ts";

/** Section 14: a via page is a document, not an app. Keep it bounded. */
export const DOCUMENT_CAP = 5_000_000;
export const NAVIGATION_TIMEOUT_MS = 25_000;
export const RENDER_SETTLE_MS = 1_200;
/** Longer than a search's; a whole article is more work than a results page. */
export const PACING_PATIENCE_MS = 8_000;

export type ViaOutcome =
  | { kind: "page"; html: string; url: string; title: string }
  /** `closed` (card CS1): the profile's config does not open this site on this machine; nothing was woken or opened, and the route says so in its own words with the way out. */
  | { kind: "refused"; reason: string; status: number; closed?: { site: string } }
  | { kind: "challenge"; site: string; profile: string; challengeId: string | null }
  /** `held` (card VL1): refused for the hold alone, nothing woken and nothing opened; the route makes its own page of it. */
  | { kind: "unavailable"; reason: string; status: number; held?: { holder: string | null; until: number } }
  /** M38: the reader document printed for bitsin, and what goes in the request with it. */
  | {
      kind: "print";
      pdf: Buffer;
      url: string;
      title: string;
      byline: string | null;
      publishedTime: string | null;
      readerHtml: string;
      images: number;
      imagesDropped: number;
      /** M39: the images readerHtml refers to by cid, sent beside it. */
      imageParts: BitsinImage[];
    }
  /** M38: the extraction was too thin for bitsin; nothing was printed. */
  | { kind: "thin"; url: string };

/**
 * Guarded and counted like every other page drive, M13.
 *
 * The owner reading an article from their phone is the daemon driving a
 * profile, so it belongs in the focus guard and on the awareness panel — it is
 * the thing they would most want the panel to say is happening, since they
 * asked for it and are waiting on it.
 */
export async function fetchVia(
  registry: Registry,
  profile: ResolvedProfile,
  target: string,
  options: Parameters<typeof fetchViaInner>[3] = {},
): Promise<ViaOutcome> {
  let site = target;
  try {
    site = new URL(target).hostname;
  } catch {
    // Not a URL we can name; the guard on the raw string is still worth having.
  }
  return registry.guardFocus(`reading ${site}`, profile.id, () =>
    fetchViaInner(registry, profile, target, options),
  );
}

async function fetchViaInner(
  registry: Registry,
  profile: ResolvedProfile,
  target: string,
  options: {
    /** Every name this daemon answers on; all of them refused as via targets. */
    daemonAddress?: string | readonly string[];
    patienceMs?: number;
    allowHosts?: readonly string[];
    /** Test-only, and separate from allowHosts so the address check stays provable. */
    allowAddresses?: readonly string[];
    /** How this device wants links written; see RewriteOptions.mode. */
    mode?: "via" | "direct" | "split";
    /** Split-DNS mode only: the domains the front answers for. */
    inScope?: readonly string[];
    /** Split-DNS mode only: this request is an out-of-scope asset. */
    asset?: boolean;
    /** M36: `reader` for the reader view; absent is the mirror. M38: `bitsin` prints the reader view. */
    view?: "mirror" | "reader" | "bitsin";
    /** A line for the reader view's toolbar, M38: why it is the reader view rather than what was asked for. */
    note?: string;
    /** M38: the top line's publication for a page; the host when absent. */
    publication?: (url: string) => string;
    /** M38: the PDF's ceiling; bitsin's unless a test says otherwise. */
    pdfBudget?: number;
  } = {},
): Promise<ViaOutcome> {
  // Card G2d: no page of the search profile's goes out through /via/ or split DNS, named or resolved.
  if (isSearchProfile(profile)) return { kind: "refused", reason: SEARCH_PROFILE_PRIVATE, status: 403 };
  // The address guard first: this is what stops /via/ being a door into the
  // home network and the tailnet, and it runs before anything is opened.
  const refusal = refuse(target, options.daemonAddress, options.allowHosts);
  if (refusal) {
    return { kind: "refused", reason: refusalReason(refusal), status: 403 };
  }

  // The same class boundary a session gets, on the same code path. "The
  // owner asked for it" has never let a subs profile reach Google.
  const decision = decideNavigation(target, profile, registry.allProfiles(), NO_DAEMON_ORIGIN);
  if (!decision.allowed) {
    if (decision.reason === "closed_here") {
      registry.noteClosed(profile.id, decision.domain ?? decision.host, "via");
      return { kind: "refused", reason: decision.detail, status: 403, closed: { site: decision.domain ?? decision.host } };
    }
    return { kind: "refused", reason: decision.detail, status: 403 };
  }

  // Card VL1: a site another machine holds is not opened here, so its profile is not woken for it either.
  const held = heldHere(registry, profile, target);
  if (held) return held;

  const asleep = await wakeForReading(registry, profile);
  if (asleep) return asleep;

  const supervisor = registry.supervisor(profile.id);
  const browser = supervisor?.browser;
  if (!browser) {
    return { kind: "unavailable", reason: `the ${profile.id} profile is not running`, status: 503 };
  }

  const breaker = registry.breakerState(profile.id);
  if (breaker.state === "open") {
    return {
      kind: "unavailable",
      reason: `${profile.id} is resting until ${breaker.until ?? "later"}`,
      status: 503,
    };
  }

  /**
   * Both levers that apply to an owner read: the site's, and the profile's
   * runaway guard. A page the owner asked for is counted by the per-domain
   * limiter exactly like a consumer's request, because the site cannot tell
   * them apart and the limiter exists for the site.
   */
  try {
    await acquireAll(registry.leversFor(profile.id, target), options.patienceMs ?? PACING_PATIENCE_MS);
  } catch (error) {
    // The hold went while the profile woke or the slot was waited for.
    const gone = error instanceof HeldElsewhereError ? heldHere(registry, profile, target) : null;
    if (gone) return gone;
    if (error instanceof PacedError) {
      return {
        kind: "unavailable",
        reason: `the next slot for ${error.lever} is at ${error.nextAllowedAt}`,
        status: 503,
      };
    }
    return { kind: "unavailable", reason: (error as Error).message, status: 502 };
  }

  const context = browser.contexts()[0] ?? (await browser.newContext());
  // In the background, like every tab the daemon opens: the owner reads it
  // on the tablet through the recorder, which works from the DOM, and a
  // background tab here renders and lazy-loads as a front one does (measured
  // 29 September 2026: visible, IntersectionObserver fired, 30 frames in 500 ms).
  const page = await openBackgroundPage(browser, context);
  /** Set when the page is worth more open than closed; see the challenge branch. */
  let keepPage = false;
  try {
    const response = await page.goto(target, {
      waitUntil: "domcontentloaded",
      timeout: NAVIGATION_TIMEOUT_MS,
    });
    /**
     * The other end of the address guard, and what closes the DNS gap.
     *
     * `refuse` checks the URL before anything opens, so it cannot catch a
     * public name that resolves to a private address. Chrome has now done the
     * resolving, and the connection's real address is a fact rather than a
     * lookup this daemon would have to race. If it lands in a refused class the
     * body is dropped unread and the answer is the same one the pre-check gives.
     */
    const server = await response?.serverAddr().catch(() => null);
    const resolved = server?.ipAddress;
    if (resolved && !options.allowAddresses?.includes(resolved)) {
      const refusedAddress = refuseAddress(resolved);
      if (refusedAddress) {
        return { kind: "refused", reason: refusalReason(refusedAddress), status: 403 };
      }
    }

    await settleOnContent(page);

    const landedOn = page.url();
    const title = await page.title().catch(() => "");
    const html = await page.content();

    const classification = classify(
      {
        requested_url: target,
        final_url: landedOn,
        title,
        html,
        status: response?.status() ?? null,
        headers: response?.headers() ?? {},
      },
      factsOf(profile),
    );

    /**
     * A wall is never served through via. The plan is explicit: a small page
     * naming the site and linking to the live view, and the ordinary challenge
     * raised as usual. Serving the challenge itself would invite the owner
     * to solve a bot check inside a page with no scripts, which cannot work.
     */
    if (classification) {
      const raised = registry.raiseChallenge({
        profile: profile.id,
        kind: classification.kind,
        url: landedOn,
        title,
        reason: `${classification.reason}, during a via fetch`,
        during: "session",
      });
      if (isInterstitial(classification.kind)) {
        const outcome = registry.recordInterstitial({
          profile: profile.id,
          kind: classification.kind,
          url: landedOn,
          reason: classification.reason,
          during: "session",
        });
        if (outcome.tripped) await onBreakerTrip(registry, profile.id);
      }
      /**
       * The tab stays open, and that is the whole point of raising a challenge.
       *
       * It did not, until now: the `finally` closed every page including this
       * one, so the daemon told the owner "come and take this over" and then
       * threw away the thing they were meant to take over. On 7 September 2026
       * a 403 on nytimes.com was raised this way and by the time anyone looked
       * there was nothing to look at — no title, no body, no way to tell a bot
       * wall from a paywall.
       *
       * A page left open is a tab in a parked window, which is where a live
       * view goes to find it.
       */
      keepPage = true;
      return {
        kind: "challenge",
        site: new URL(landedOn).hostname,
        profile: profile.id,
        challengeId: raised.id,
      };
    }

    // The rewrite runs inside the page, on the rendered DOM rather than on the
    // HTML the server sent — which is what the plan asks for, and what a
    // client-rendered site requires.
    const fetchedAt = new Date().toISOString();
    /**
     * Serialised and called with `document` explicitly, the same way the engine
     * parsers are evaluated. `page.evaluate(fn, arg)` passes the argument as
     * the function's *first* parameter, so handing it `rewriteDocument`
     * directly gave the options object to the `doc` parameter and undefined to
     * `options` — which failed loudly, and would have been much worse if the
     * signature had happened to tolerate it.
     */
    const rewriteOptions = {
      base: landedOn,
      profile: profile.id,
      viaPrefix: `/via/${encodeURIComponent(profile.id)}`,
      fetchedAt,
      mode: options.mode ?? ("via" as const),
      // Split-DNS mode only; the rewriter ignores it otherwise. Serialised into
      // the page with everything else, so it has to be plain data.
      inScope: options.inScope ? [...options.inScope] : undefined,
    };
    const toolbar = {
      base: landedOn,
      profile: profile.id,
      viaPrefix: `/via/${encodeURIComponent(profile.id)}`,
      fetchedAt,
      mode: options.mode ?? ("via" as const),
    };

    /**
     * The reader view, M36: the article as Readability finds it, in the
     * daemon's own template, through the same rewriter. Before the mirror's
     * rewrite, which changes the live DOM; Readability works on a clone. A thin
     * extraction falls through to the mirror below, with a line saying so.
     */
    let note: string | undefined;
    let fellThrough: ReaderExtraction | null = null;

    /**
     * M38: the same extraction, printed for bitsin rather than served. A thin
     * one sends nothing: bitsin needs an article, and the owner gets the
     * full page one tap away instead.
     */
    if (options.view === "bitsin") {
      const extraction = (await page.evaluate(readerExpression()).catch(() => null)) as ReaderExtraction | null;
      const verdict = extraction ? readerVerdict(extraction) : ({ serve: false } as const);
      if (!verdict.serve || !extraction?.article) {
        if (extraction) recordReader(registry, profile.id, landedOn, "too thin for the reading service", extraction, 0);
        return { kind: "thin", url: landedOn };
      }
      const article = extraction.article;
      const articleTitle = article.title || title;
      const sourceUrl = stripSourceUrl(landedOn);
      const printHtml = bitsinPrintDocument(
        { title: articleTitle, byline: article.byline, content: article.content },
        {
          publication: options.publication?.(landedOn) ?? new URL(landedOn).hostname.replace(/^www\./, ""),
          sourceUrl,
          publishedDay: publishedDay(article.publishedTime),
        },
      );
      const sanitised = (await page.evaluate(sanitiseExpression(printHtml))) as string;
      const printed = await printForBitsin(browser, context, sanitised, options.pdfBudget);
      registry.autoResolve(profile.id, landedOn, response?.status() ?? null);
      return {
        kind: "print",
        pdf: printed.pdf,
        url: landedOn,
        title: articleTitle,
        byline: article.byline,
        publishedTime: article.publishedTime,
        // M39: the print step's HTML, its images referred to by cid.
        readerHtml: printed.readerHtml,
        images: printed.images,
        imagesDropped: printed.imagesDropped,
        imageParts: printed.imageParts,
      };
    }

    if (options.view === "reader") {
      const extraction = (await page.evaluate(readerExpression()).catch(() => null)) as ReaderExtraction | null;
      const verdict = extraction
        ? readerVerdict(extraction)
        : ({ serve: false, note: "the reader view could not read this page, so this is the full page" } as const);
      if (verdict.serve && extraction?.article) {
        const readerOptions = { ...rewriteOptions, view: "reader" as const };
        const readerHtml = (await page.evaluate(
          `(() => { const doc = new DOMParser().parseFromString(${JSON.stringify(readerDocument(extraction.article, landedOn))}, "text/html"); ` +
            `(${rewriteDocument.toString()})(doc, ${JSON.stringify(readerOptions)}); ` +
            `return "<!doctype html>\\n" + doc.documentElement.outerHTML; })()`,
        )) as string;
        const withReaderBanner = insertBanner(
          readerHtml,
          banner({ ...toolbar, view: "reader", ...(options.note ? { note: options.note } : {}) }, landedOn),
        );
        if (withReaderBanner.length > DOCUMENT_CAP) {
          return { kind: "unavailable", reason: "that page is larger than via will serve", status: 413 };
        }
        recordReader(registry, profile.id, landedOn, "reader", extraction, Buffer.byteLength(withReaderBanner));
        registry.autoResolve(profile.id, landedOn, response?.status() ?? null);
        return { kind: "page", html: withReaderBanner, url: landedOn, title: extraction.article.title || title };
      }
      if (!verdict.serve) {
        note = verdict.note;
        fellThrough = extraction ?? { readerable: false, pageTextLength: 0, article: null };
      }
    }

    await page.evaluate(
      `(${rewriteDocument.toString()})(document, ${JSON.stringify(rewriteOptions)})`,
    );

    const rewritten = await page.content();
    const withBanner = insertBanner(rewritten, banner({ ...toolbar, ...(note ? { note } : {}) }, landedOn));
    if (fellThrough) recordReader(registry, profile.id, landedOn, "fell through to the full page", fellThrough, Buffer.byteLength(withBanner));

    if (withBanner.length > DOCUMENT_CAP) {
      return {
        kind: "unavailable",
        reason: "that page is larger than via will serve",
        status: 413,
      };
    }

    /**
     * The wall is gone, so the attention item saying otherwise should go too.
     *
     * The reading proxy raises its own challenges — it classifies the page it
     * fetched rather than leaving that to the navigation watch, which skips
     * tabs the daemon owns — but it never took the other half of that deal. So
     * a 403 on nytimes.com raised on 7 September was still on the owner's
     * dashboard demanding a takeover after the same profile had fetched the
     * same article successfully twice, because nothing told it.
     *
     * `autoResolve` is the daemon's own word for this and already knows the
     * rules: same registrable domain, never a rehearsal, "human" rather than
     * "auto" if someone was watching the live view when it cleared, and — since
     * 12 September 2026 — not on a page the server refused. A via read renders
     * an error page perfectly happily, so this call could retire a wall on the
     * evidence of a 503 exactly as the navigation watch did.
     */
    registry.autoResolve(profile.id, landedOn, response?.status() ?? null);

    return { kind: "page", html: withBanner, url: landedOn, title };
  } catch (error) {
    return { kind: "unavailable", reason: (error as Error).message, status: 502 };
  } finally {
    if (!keepPage) await page.close().catch(() => undefined);
  }
}

/** Put the banner immediately inside <body>, or at the front if there is none. */
export function insertBanner(html: string, bannerHtml: string): string {
  const match = /<body[^>]*>/i.exec(html);
  if (!match) return bannerHtml + html;
  const at = match.index + match[0].length;
  return html.slice(0, at) + bannerHtml + html.slice(at);
}


/** Section 14: an asset is not a document, and the caps say so. */
export const ASSET_CAP = 8_000_000;
export const ASSET_TIMEOUT_MS = 15_000;
/** A few minutes: long enough that a page's images cost one fetch each. */
export const ASSET_CACHE_S = 300;

export type ViaAsset =
  | { kind: "asset"; body: Buffer; contentType: string }
  | { kind: "refused"; reason: string; status: number }
  | { kind: "unavailable"; reason: string; status: number };

/**
 * Fetch one asset with the profile's cookies and **without a navigation**.
 *
 * The plan is explicit that assets do not count against pacing: a page with
 * forty images is one page load, not forty-one. `context.request` is Playwright's
 * HTTP client bound to the browser context, so it carries that profile's
 * cookies and its session — which is the whole point, since a subscriber's
 * images are often behind the same session as their article — while never
 * opening a tab or touching the navigation watch.
 *
 * The address guard and the class boundary still apply. An asset reference is
 * attacker-controlled in exactly the way a document URL is: it comes off a page
 * the daemon did not write.
 */
export async function fetchViaAsset(
  registry: Registry,
  profile: ResolvedProfile,
  target: string,
  options: { daemonAddress?: string | readonly string[]; allowHosts?: readonly string[] } = {},
): Promise<ViaAsset> {
  if (isSearchProfile(profile)) return { kind: "refused", reason: SEARCH_PROFILE_PRIVATE, status: 403 };
  const refusal = refuse(target, options.daemonAddress, options.allowHosts);
  if (refusal) return { kind: "refused", reason: refusalReason(refusal), status: 403 };

  const decision = decideNavigation(target, profile, registry.allProfiles(), NO_DAEMON_ORIGIN);
  if (!decision.allowed) {
    if (decision.reason === "closed_here") registry.noteClosed(profile.id, decision.domain ?? decision.host, "via");
    return { kind: "refused", reason: decision.detail, status: 403 };
  }

  const asleep = await wakeForReading(registry, profile);
  if (asleep) return asleep;

  const browser = registry.supervisor(profile.id)?.browser;
  if (!browser) {
    return { kind: "unavailable", reason: `the ${profile.id} profile is not running`, status: 503 };
  }

  try {
    /**
     * Inside the guard, because a supervisor can hold a browser that is not
     * usable — one that crashed, or is still coming up. That should read as
     * "the profile cannot fetch this right now", not as a 500 from the daemon.
     */
    const context = browser.contexts?.()?.[0];
    if (!context?.request) {
      return { kind: "unavailable", reason: `the ${profile.id} profile is not ready`, status: 503 };
    }

    const response = await context.request.get(target, { timeout: ASSET_TIMEOUT_MS });
    if (!response.ok()) {
      return { kind: "unavailable", reason: `the site answered ${response.status()}`, status: 502 };
    }

    const body = await response.body();
    if (body.length > ASSET_CAP) {
      return { kind: "unavailable", reason: "that asset is larger than via will serve", status: 413 };
    }

    return {
      kind: "asset",
      body,
      // Whatever the site said, minus any charset games; a missing type is a
      // download prompt on a phone.
      contentType: response.headers()["content-type"] ?? "application/octet-stream",
    };
  } catch (error) {
    return { kind: "unavailable", reason: (error as Error).message, status: 502 };
  }
}

/**
 * Wake the profile a via read needs, M35 (9 October 2026).
 *
 * Via never called `ensureAwake`. Sleeping arrived with the live view, leases,
 * recipes and googlong all calling it, and via was missed, which nobody felt
 * until the front page sent story links through /via: the tablet answered
 * "the baltimorebanner profile is not running" for a profile the memory saver
 * had slept after the 05:00 run. docs/m27-reading-path.md already said the
 * daemon wakes the profile here.
 *
 * `look`, the live view's reason: an owner reading is somebody looking, so
 * an idle reader does not hold the full wake window, and one who keeps
 * following links keeps it through the navigation clause. Called for every
 * asset too; a profile already awake answers at once, and a stronger reason
 * already recorded is never downgraded (`Registry.noteWake`).
 *
 * Null when the profile is up. When it is not, the 503 says which case: a
 * profile the owner stopped is not woken on purpose, and one that would not
 * start is a different thing to go and look at.
 */
async function wakeForReading(
  registry: Registry,
  profile: ResolvedProfile,
): Promise<{ kind: "unavailable"; reason: string; status: 503 } | null> {
  if (await registry.ensureAwake(profile.id, undefined, "look")) return null;
  const reason = registry.handoff(profile.id)
    ? `the ${profile.id} profile is ${HANDED_OFF_REASON}`
    : registry.stoppedByOperator(profile.id)
    ? `you stopped the ${profile.id} profile, so it was not woken; start it to read through it`
    : !profile.enabled
      ? `the ${profile.id} profile is disabled`
      : `the ${profile.id} profile is asleep and could not be started in time`;
  return { kind: "unavailable", reason, status: 503 };
}

/** Card VL1: the refusal where another machine holds this profile's site, or this one may not use it yet; null where nothing stands in the way. No address in its words. */
function heldHere(registry: Registry, profile: ResolvedProfile, target: string): Extract<ViaOutcome, { kind: "unavailable" }> | null {
  const held = registry.heldElsewhere(profile.id, target);
  if (!held) return null;
  const reason = held.holder ? `${held.holder} is the machine that reads this site now, so it was not opened here` : "this machine may not read this site yet; try again in a few minutes";
  return { kind: "unavailable", reason, status: 503, held };
}

/** How often the settle looks, how long the page must hold still, and the most it waits. */
export const SETTLE_POLL_MS = 300;
export const SETTLE_STABLE_MS = 1_000;
export const SETTLE_CAP_MS = 8_000;

/**
 * Wait for the page's content, not for a clock, 9 October 2026.
 *
 * The snapshot used to be taken RENDER_SETTLE_MS after DOMContentLoaded,
 * whatever the page was doing then. The Baltimore Banner's article reached the
 * tablet with its header and no body: the read had arrived as the profile woke
 * from sleep, and the page's subscriber check (Piano) was still deciding. On a
 * warm profile the same article had its body at DOMContentLoaded. A page can
 * fill in late, and the tablet runs none of its scripts, so what the snapshot
 * holds is all there will ever be.
 *
 * So, with RENDER_SETTLE_MS as the floor: the page's visible text length and
 * image count are read every SETTLE_POLL_MS until they hold still for
 * SETTLE_STABLE_MS, for at most SETTLE_CAP_MS. Then one scroll to the bottom
 * and back, so lazy sections and images render, and a last short settle.
 */
export async function settleOnContent(page: { waitForTimeout(ms: number): Promise<void>; evaluate<T>(fn: () => T): Promise<T> }): Promise<void> {
  const started = Date.now();
  await page.waitForTimeout(RENDER_SETTLE_MS);
  const measure = () =>
    page
      .evaluate(() => ({ text: document.body ? document.body.innerText.length : 0, images: document.images.length }))
      .catch(() => ({ text: -1, images: -1 }));
  let last = await measure();
  let stableSince = Date.now();
  while (Date.now() - started < SETTLE_CAP_MS) {
    await page.waitForTimeout(SETTLE_POLL_MS);
    const now = await measure();
    if (now.text !== last.text || now.images !== last.images) {
      last = now;
      stableSince = Date.now();
    } else if (Date.now() - stableSince >= SETTLE_STABLE_MS) {
      break;
    }
  }
  await page
    .evaluate(async () => {
      const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      const step = Math.max(200, window.innerHeight);
      for (let y = 0, n = 0; y < document.documentElement.scrollHeight && n < 30; y += step, n += 1) {
        window.scrollTo(0, y);
        await pause(80);
      }
      window.scrollTo(0, 0);
    })
    .catch(() => undefined);
  await page.waitForTimeout(SETTLE_POLL_MS);
}

/**
 * One line per reader read, M36 (9 October 2026): what was asked, what came
 * back, and the numbers the thresholds judged, so the next measurement of the
 * reader view comes from the log rather than another read of the page. The
 * site's host, not the whole address; counts, not text.
 */
function recordReader(
  registry: Registry,
  profile: string,
  url: string,
  verdict: "reader" | "fell through to the full page" | "too thin for the reading service",
  extraction: ReaderExtraction,
  bytes: number,
): void {
  let host = url;
  try {
    host = new URL(url).hostname;
  } catch {
    // Keep what was given.
  }
  const article = extraction.article;
  const paragraphs = article ? (article.content.match(/<p[\s>]/gi) ?? []).length : 0;
  registry.record({
    level: "info",
    profile,
    type: "via.reader",
    msg:
      `${host}: ${verdict}; extracted ${article?.textLength ?? 0} of ${extraction.pageTextLength} characters, ` +
      `${paragraphs} paragraph(s), ${bytes} bytes served${extraction.readerable ? "" : "; not readerable"}` +
      describePrune(extraction.prune),
  });
}
