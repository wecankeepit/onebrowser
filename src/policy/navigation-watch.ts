/**
 * Enforcement on the daemon's own CDP connection, plan section 7.
 *
 * Every top-level document request on every profile is decided before it leaves
 * the machine. Section 7 describes catching `frameNavigated` and sending the tab
 * to `about:blank`, which works but lets the request go out first — the site
 * learns the profile asked. Pausing the request instead means a denied
 * navigation never reaches the network at all. Both are here: interception is
 * the mechanism, and the bounce is the backstop for anything it misses.
 *
 * Two details make this reliable rather than nearly reliable:
 *
 *   - `Target.setAutoAttach` with `waitForDebuggerOnStart` holds a brand-new tab
 *     until interception is enabled on it. Without that, a consumer that calls
 *     `newPage` and `goto` in the same breath can get its first request out
 *     before the daemon has attached, which is exactly the navigation most
 *     worth catching.
 *   - The `Fetch` pattern is Document-only, so sub-resources are never paused.
 *     Section 7 says as much: a subscription site loading fonts or scripts from
 *     Google works normally.
 */
import type { CdpClient, CdpEvent } from "../chrome/cdp-client.ts";
import type { ResolvedProfile } from "../config/load.ts";
import type { Logger } from "../logging.ts";
import type { Registry } from "../registry/index.ts";
import { classifySignals, classifyUrl, contentWasReplaced, factsOf, isInterstitial } from "../challenge/classify.ts";
import { PAGE_SIGNALS_EXPRESSION, readEvaluatedSignals } from "./page-signals.ts";
import { onBreakerTrip } from "../api/search.ts";
import { decideNavigation, type DaemonOrigin, type EnforcedProfile, type SurfaceGrant } from "./enforce.ts";
import type { ProfileFacts } from "./resolve.ts";
import { hostKeys } from "./resolve.ts";
import { withoutQuery } from "../challenge/ladder.ts";
import { isGoogleSsoHost } from "./google-domains.ts";
import { claimedDomains } from "../config/load.ts";
import { archiveFailure, isArchiveUrl, retryAfterMs } from "../home-archive/index.ts";

/** Section 7: a round trip that takes longer than this was not silent. */
export const SILENT_ROUNDTRIP_MS = 10_000;

interface SsoVisit {
  host: string;
  from: string | null;
  at: number;
}

interface AttachedTarget {
  targetId: string;
  rootFrameId: string;
  /** Where this tab was last sent, and what the document response said. */
  url: string;
  status: number | null;
  headers: Record<string, string>;
  requestedUrl: string;
  /** When this tab was last navigated, which is how the live view picks one. */
  lastNavigatedAt: number;
  /** Interception is on: its document requests are paused for a decision. */
  enforced: boolean;
}

export interface WatcherOptions {
  registry: Registry;
  profile: ResolvedProfile;
  logger: Logger;
  /**
   * Where the daemon itself is, M13, so the idle page can be allowed in the one
   * tab the daemon loads it into and refused everywhere else. Read on each
   * decision rather than captured, because the idle tab is not known until the
   * profile has started.
   */
  /**
   * **Required.** This is the enforcement point, and an enforcement point that
   * cannot recognise the daemon's own origin is the hole the rule exists to
   * close. It was optional, and a harness that omitted it got a watcher whose
   * daemon-origin refusal was silently inert — which is how the live-view suite
   * ran for a milestone against enforcement that could not answer this
   * question.
   */
  daemonOrigin: () => DaemonOrigin;
}

export class NavigationWatcher {
  #registry: Registry;
  #profile: ResolvedProfile;
  #logger: Logger;
  #client: CdpClient | null = null;
  #targets = new Map<string, AttachedTarget>();
  /** Card H1: network ids of paused top-level archive.org requests that have not yet answered or failed. */
  #archiveDocuments = new Set<string>();
  #sso: SsoVisit | null = null;
  #lastOwnHost: string | null = null;
  #daemonOrigin: () => DaemonOrigin;
  #stopped = false;

  constructor(options: WatcherOptions) {
    this.#registry = options.registry;
    this.#profile = options.profile;
    this.#logger = options.logger.child({ profile: options.profile.id });
    this.#daemonOrigin = options.daemonOrigin;
  }

  /**
   * Take over a connected CDP client and start enforcing. New tabs are paused
   * on creation until interception is live on them.
   */
  async start(client: CdpClient): Promise<void> {
    this.#stopped = false;
    this.#client = client;
    client.on("event", (event) => this.#onEvent(event));
    client.on("close", () => {
      this.#targets.clear();
    });

    await client.send("Target.setAutoAttach", {
      autoAttach: true,
      waitForDebuggerOnStart: true,
      flatten: true,
    });
  }

  /**
   * Undo what `start` turned on, rather than only stopping listening.
   *
   * Chrome does not care that the watch has lost interest: `Fetch` stays
   * enabled and every document request is paused waiting for an answer that is
   * no longer coming, and auto-attach still holds each new tab for a debugger
   * that never arrives. A page that would have loaded in a moment then hangs
   * for as long as its caller is willing to wait.
   *
   * The daemon has not met this, because the only thing that stops a watch is
   * the profile going away and taking its Chrome with it. A test that stops one
   * and keeps using the browser meets it immediately, which is how it turned up.
   */
  async stop(): Promise<void> {
    if (this.#stopped) return;
    this.#stopped = true;

    const client = this.#client;
    const sessions = [...this.#targets.keys()];
    this.#targets.clear();
    this.#client = null;
    if (!client) return;

    await client
      .send("Target.setAutoAttach", { autoAttach: false, waitForDebuggerOnStart: false, flatten: true })
      .catch(() => undefined);
    for (const sessionId of sessions) {
      // Disabling Fetch releases whatever it is holding.
      await client.send("Fetch.disable", {}, sessionId).catch(() => undefined);
      await client.send("Network.disable", {}, sessionId).catch(() => undefined);
    }
  }

  get attachedTargets(): number {
    return this.#targets.size;
  }

  /** Is this tab under enforcement: attached, with its document requests intercepted? */
  enforces(targetId: string): boolean {
    for (const target of this.#targets.values()) {
      if (target.targetId === targetId && target.enforced) return true;
    }
    return false;
  }

  /**
   * When a tab was last navigated. Section 11: the live view opens on the tab
   * the owner was most recently using, and the watch is the only thing that
   * knows which that is — Chrome's target list is in creation order.
   */
  lastNavigatedAt(targetId: string): number | undefined {
    for (const target of this.#targets.values()) {
      if (target.targetId === targetId) return target.lastNavigatedAt || undefined;
    }
    return undefined;
  }

  /** What a page's event set off could not be finished. Said, and nothing else ends with it. */
  readonly #broke = (error: unknown): void => this.#logger.error({ err: error }, "a page's event could not be handled");

  #onEvent(event: CdpEvent): void {
    if (this.#stopped) return;
    switch (event.method) {
      case "Target.attachedToTarget":
        void this.#onAttached(event).catch(this.#broke);
        return;
      case "Target.detachedFromTarget":
        this.#onDetached(event);
        return;
      case "Fetch.requestPaused":
        // One that breaks before it answers leaves the request held: the page waits, and nothing is let through.
        void this.#onRequestPaused(event).catch(this.#broke);
        return;
      case "Page.frameNavigated":
        this.#onFrameNavigated(event);
        return;
      case "Network.responseReceived":
        this.#onResponseReceived(event);
        return;
      case "Network.loadingFailed":
        this.#onLoadingFailed(event);
        return;
      case "Page.loadEventFired":
        void this.#onLoad(event).catch(this.#broke);
        return;
      default:
        return;
    }
  }

  async #onAttached(event: CdpEvent): Promise<void> {
    const sessionId = String(event.params["sessionId"] ?? "");
    const info = event.params["targetInfo"] as { type?: string; targetId?: string } | undefined;
    const client = this.#client;
    if (!client || !sessionId) return;

    // Whatever happens below, the target must be let go, or the tab hangs
    // forever waiting for a debugger that never answers.
    const resume = async () => {
      await client
        .send("Runtime.runIfWaitingForDebugger", {}, sessionId)
        .catch(() => undefined);
    };

    if (info?.type !== "page") {
      await resume();
      return;
    }

    /**
     * One enforcing session per tab, 9 October 2026.
     *
     * Every `Target.attachToTarget` on this connection announces itself here,
     * whoever sent it: the supervisor's idle page, the live view, parking, the
     * reading tools. Each was being taken for a new tab. The idle page's
     * session detached a few milliseconds later, mid-enable, and every headed
     * launch logged "could not enforce on a new target" (41 lines that day),
     * while the tab was enforced all along on the auto-attached session. A
     * long-lived one, the live view's, got a second interception on the same
     * tab, so each document request was paused and decided twice. The first
     * session to arrive enforces; the rest belong to whoever asked for them.
     */
    const targetId = info.targetId ?? "";
    if (targetId && this.#sessionFor(targetId) !== null) {
      await resume();
      return;
    }
    // Claimed before the first await, so a second session arriving mid-enable sees it.
    const attached: AttachedTarget = {
      targetId,
      rootFrameId: targetId,
      url: "",
      status: null,
      headers: {},
      requestedUrl: "",
      lastNavigatedAt: 0,
      enforced: false,
    };
    this.#targets.set(sessionId, attached);

    try {
      await client.send("Page.enable", {}, sessionId);
      const tree = (await client.send("Page.getFrameTree", {}, sessionId)) as {
        frameTree?: { frame?: { id?: string } };
      };
      attached.rootFrameId = tree.frameTree?.frame?.id ?? targetId;

      await client.send(
        "Fetch.enable",
        { patterns: [{ urlPattern: "*", requestStage: "Request", resourceType: "Document" }] },
        sessionId,
      );
      attached.enforced = true;
      // Section 9's detection needs the document response's status and headers,
      // which only Network reports.
      await client.send("Network.enable", {}, sessionId);
    } catch (error) {
      if (this.#targets.get(sessionId) === attached) {
        this.#logger.warn({ err: error }, "could not enforce on a new target");
      } else {
        // Detached mid-enable: `#onDetached` has already put the tab back under
        // enforcement on a session of the watch's own, or the tab is gone.
        this.#logger.debug({ err: error, targetId }, "a session detached before enforcement was on; the tab is re-attached");
      }
    } finally {
      await resume();
    }
  }

  /** The session enforcing this tab, if any. */
  #sessionFor(targetId: string): string | null {
    for (const [sessionId, target] of this.#targets) {
      if (target.targetId === targetId) return sessionId;
    }
    return null;
  }

  /**
   * A session went away. If it was the one enforcing a tab and the tab is
   * still there, attach again, so the tab is never left without enforcement
   * because somebody else's session ended. A destroyed tab refuses the attach,
   * which is the answer.
   */
  #onDetached(event: CdpEvent): void {
    const sessionId = String(event.params["sessionId"] ?? "");
    const gone = this.#targets.get(sessionId);
    if (!gone) return;
    this.#targets.delete(sessionId);
    const client = this.#client;
    if (!client || this.#stopped || !gone.targetId) return;
    void client
      .send("Target.attachToTarget", { targetId: gone.targetId, flatten: true })
      .catch((error: unknown) => {
        this.#logger.debug({ err: error, targetId: gone.targetId }, "the tab was gone before it could be re-attached");
      });
  }

  async #onRequestPaused(event: CdpEvent): Promise<void> {
    const client = this.#client;
    const sessionId = event.sessionId;
    if (!client || !sessionId) return;

    const requestId = String(event.params["requestId"] ?? "");
    const frameId = String(event.params["frameId"] ?? "");
    const request = event.params["request"] as { url?: string } | undefined;
    const url = request?.url ?? "";

    const answer = async (method: string, params: Record<string, unknown>) => {
      await client.send(method, params, sessionId).catch((error: unknown) => {
        // The tab can go away between the pause and the answer.
        this.#logger.debug({ err: error, method }, "could not answer a paused request");
      });
    };

    // Only top-level documents are policy. An iframe is a sub-resource.
    const target = this.#targets.get(sessionId);
    if (target && frameId && frameId !== target.rootFrameId) {
      await answer("Fetch.continueRequest", { requestId });
      return;
    }

    const decision = decideNavigation(url, this.#enforcedProfile(), this.#profileFacts(), this.#daemon(target?.targetId), this.#grant(target?.targetId));
    if (!decision.allowed) {
      await answer("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" });
      // Card CS1: a closed site is a visit not made: no denial counted, no violation against a session, no wall; one info note an hour.
      if (decision.reason === "closed_here") {
        this.#registry.noteClosed(this.#profile.id, decision.domain ?? decision.host, "watch");
        // The tab does not stay on an error page of that site: it goes back to nothing, as a page bounced after loading does.
        void client.send("Page.navigate", { url: "about:blank" }, sessionId).catch(() => undefined);
      } else this.#recordDenial(url, decision.detail);
      return;
    }

    await answer("Fetch.continueRequest", { requestId });
    // Card H1: remembered (by its network id) so a failure without an answer can be told from its URL; a few at most.
    const networkId = String(event.params["networkId"] ?? "");
    if (networkId && isArchiveUrl(url)) {
      if (this.#archiveDocuments.size >= 50) this.#archiveDocuments.clear();
      this.#archiveDocuments.add(networkId);
    }
    if (target) {
      target.requestedUrl = url;
      target.url = url;
      target.status = null;
      target.headers = {};
      target.lastNavigatedAt = Date.now();
    }
    /**
     * The idle page is the daemon talking to itself and is not a navigation in
     * any sense the pacer cares about.
     *
     * This shipped counted, on 7 September 2026, and took about seven minutes
     * to break the daemon: the page refreshes itself every ten seconds, which
     * is 360 top-level navigations an hour against a max_per_hour of 40. All
     * three profiles logged pace_exceeded within a second of each other, burned
     * the hour and then the day, and refused every real request — googlong's
     * work and the owner's own reading from their phone, which came back
     * "the next slot for pgcmls is at 04:00 tomorrow".
     *
     * Pacing exists to keep the daemon from looking like a robot to a *site*.
     * Loopback is not a site. Nothing here counts: not the pacer's history, not
     * navigations_today, not the interstitial check that feeds the breaker.
     */
    if (decision.reason === "daemon_idle_page") return;

    // The watch is the single owner of pacing history and navigations_today,
    // whoever caused the navigation. The URL comes along because M16 counts the
    // site as well as the profile, and this is where the site is known.
    this.#registry.recordNavigation(this.#profile.id, url);
    this.#trackSso(url, decision.reason);
    // A refresh run's own tab is counted and policed like any other, but the
    // recipe is the one that says what it found there.
    if (!this.#ownsTarget(target)) this.#checkInterstitial(url);
  }

  /** The daemon's origin plus the tab this decision is about. */
  /** M32: what this one tab holds beyond its profile (see Registry.grantGoogleSurface); usually nothing. */
  #grant(targetId: string | undefined): SurfaceGrant | null {
    return this.#registry.googleSurfaceGrant(this.#profile.id, targetId);
  }

  #daemon(targetId: string | undefined): DaemonOrigin & { targetId?: string | null } {
    return { ...this.#daemonOrigin(), targetId: targetId ?? null };
  }

  #ownsTarget(target: { targetId: string } | undefined): boolean {
    return target ? this.#registry.ownsTarget(this.#profile.id, target.targetId) : false;
  }

  /**
   * The watch never sees a page body, so `/sorry/` in the path is the one
   * interstitial rule it can apply. The richer rules run where the body is
   * available, in the search path and in keep-alive visits.
   */
  #checkInterstitial(url: string): void {
    const classification = classifyUrl(url);
    if (!classification) return;
    const outcome = this.#registry.recordInterstitial({
      profile: this.#profile.id,
      kind: classification.kind,
      url,
      reason: classification.reason,
      during: "session",
      // Section 9's Challenge carries the session it happened in. The watch sees
      // a profile, not a session, so this is the same newest-open-session guess
      // a denial is attributed with.
      sessionId: this.#registry.sessions.currentSession(this.#profile.id)?.id ?? null,
    });
    if (outcome.tripped) void onBreakerTrip(this.#registry, this.#profile.id);
  }

  /** Keep the document response for the page, which is what the rules read. */
  #onResponseReceived(event: CdpEvent): void {
    const target = event.sessionId ? this.#targets.get(event.sessionId) : undefined;
    if (!target) return;
    if (event.params["type"] !== "Document") return;
    if (event.params["frameId"] !== target.rootFrameId) return;

    const response = event.params["response"] as
      | { status?: number; headers?: Record<string, string>; url?: string }
      | undefined;
    target.status = response?.status ?? null;
    target.headers = response?.headers ?? {};
    target.url = response?.url ?? target.url;
    // Card H1: what archive.org answered a page load with is the one budget's evidence (a 429 stops the identity for an hour, on both nodes).
    const requestId = String(event.params["requestId"] ?? "");
    this.#archiveDocuments.delete(requestId);
    if (typeof response?.status === "number" && response.url && isArchiveUrl(response.url)) {
      // Card AB1a: a 429's Retry-After (header names arrive in whatever case the server used).
      const header = Object.entries(response.headers ?? {}).find(([name]) => name.toLowerCase() === "retry-after")?.[1];
      this.#registry.homeArchive.told(response.status, undefined, response.status === 429 ? retryAfterMs(header, Date.now()) : null);
    }
  }

  /** Card H1: a top-level load of an archive.org page that failed without an answer (refused or dropped connection). */
  #onLoadingFailed(event: CdpEvent): void {
    const requestId = String(event.params["requestId"] ?? "");
    if (!this.#archiveDocuments.delete(requestId)) return;
    const said = archiveFailure(String(event.params["errorText"] ?? ""));
    if (said) this.#registry.homeArchive.told(said);
  }

  /**
   * Section 9: detection runs on every top-level navigation that completes. The
   * watch has the response already; one evaluate gets the four things about the
   * page the rules need, without fetching the document.
   */
  async #onLoad(event: CdpEvent): Promise<void> {
    const client = this.#client;
    const sessionId = event.sessionId;
    const target = sessionId ? this.#targets.get(sessionId) : undefined;
    if (!client || !sessionId || !target || !target.url) return;

    // A tab a refresh run opened classifies itself. The watch reading the same
    // page and raising its own challenge produces, at best, a duplicate of what
    // the run result already says, and at worst an attention item about the
    // login page the recipe went to on purpose.
    if (this.#ownsTarget(target)) return;

    let evaluated;
    try {
      evaluated = readEvaluatedSignals(
        await client.send(
          "Runtime.evaluate",
          { expression: PAGE_SIGNALS_EXPRESSION, returnByValue: true, awaitPromise: false },
          sessionId,
        ),
      );
    } catch (error) {
      this.#logger.debug({ err: error }, "could not read page signals");
      return;
    }

    const requested = target.requestedUrl || target.url;
    const classification = classifySignals(
      {
        requested_url: requested,
        final_url: target.url,
        status: target.status,
        headers: target.headers,
        ...evaluated,
        // M22's second signal. The page supplies is_whole_page; this one needs
        // only the two URLs, which the watch already has.
        content_replaced: contentWasReplaced(requested, target.url),
      },
      factsOf(this.#profile),
    );

    if (!classification) {
      // Section 9's automatic resolution: a completed navigation that does not
      // classify means whatever was in the way is gone — unless the server
      // said otherwise, which `autoResolve` checks. An error page classifies as
      // nothing and is evidence of nothing.
      this.#registry.autoResolve(this.#profile.id, target.url, target.status);
      return;
    }

    const raised = isInterstitial(classification.kind)
      ? this.#registry.recordInterstitial({
          profile: this.#profile.id,
          kind: classification.kind,
          url: target.url,
          title: evaluated.title,
          reason: classification.reason,
          during: "session",
          sessionId: this.#registry.sessions.currentSession(this.#profile.id)?.id ?? null,
        })
      : {
          challenge: this.#registry.raiseChallenge({
            profile: this.#profile.id,
            kind: classification.kind,
            url: target.url,
            title: evaluated.title,
            reason: classification.reason,
            during: "session",
            sessionId: this.#registry.sessions.currentSession(this.#profile.id)?.id ?? null,
          }),
          tripped: false,
        };

    if (raised.tripped) void onBreakerTrip(this.#registry, this.#profile.id);
  }

  /** Section 7's literal mechanism, kept as the backstop. */
  #onFrameNavigated(event: CdpEvent): void {
    const client = this.#client;
    const sessionId = event.sessionId;
    if (!client || !sessionId) return;

    const frame = event.params["frame"] as { id?: string; url?: string } | undefined;
    const target = this.#targets.get(sessionId);
    if (!frame?.url || !target) return;
    if (frame.id !== target.rootFrameId) return;

    target.lastNavigatedAt = Date.now();

    const decision = decideNavigation(frame.url, this.#enforcedProfile(), this.#profileFacts(), this.#daemon(target.targetId), this.#grant(target.targetId));
    if (decision.allowed) {
      this.#trackSso(frame.url, decision.reason);
      return;
    }

    if (decision.reason === "closed_here") this.#registry.noteClosed(this.#profile.id, decision.domain ?? decision.host, "watch");
    else this.#recordDenial(frame.url, `${decision.detail} (bounced after loading)`);
    void client.send("Page.navigate", { url: "about:blank" }, sessionId).catch(() => undefined);
  }

  /**
   * These two build `ProfileFacts` by hand, and that is how the M19 guard came
   * to hold everywhere except here: `enabled` was optional, this did not copy
   * it, and `enabled !== false` read the absence as "on". The field is required
   * now, so a future omission is a compile error rather than twenty seconds of
   * denied fetches. Both are typed deliberately, so the compiler checks them.
   */
  #enforcedProfile(): EnforcedProfile {
    return {
      id: this.#profile.id,
      class: this.#profile.class,
      // Its sites' domains too, M22 — this is the check that refuses a
      // navigation, so a site whose domains were missing here would be a site
      // the profile cannot visit.
      domains: claimedDomains(this.#profile),
      enabled: this.#profile.enabled,
      google_sso: this.#profile.google_sso,
      // M22: whether this profile's session is a Google one, which decides
      // whether it may read the account host it claims.
      ...(this.#profile.class === "subs" ? { login: this.#profile.login } : {}),
      // M33: the one Google product this profile may use, if its config names it.
      ...(this.#profile.class === "subs" && this.#profile.google_product ? { google_product: this.#profile.google_product } : {}),
      // Card G2: the search profile the defaults line names.
      ...(this.#profile.class === "subs" && this.#profile.google_search ? { google_search: true as const } : {}),
      // Card CS1: the sites this machine does not open through this profile.
      ...(this.#profile.sites_closed_here ? { sites_closed_here: this.#profile.sites_closed_here } : {}),
    };
  }

  #profileFacts(): ProfileFacts[] {
    return this.#registry.config.profiles.map((p) => ({
      id: p.id,
      class: p.class,
      // Its own and its sites', because a site's domains are its profile's
      // claim. See `claimedDomains`.
      domains: claimedDomains(p),
      enabled: p.enabled,
      // Card G2: which profile Google's results pages belong to, so anon is refused them here too.
      ...(p.class === "subs" && p.google_search ? { google_search: true as const } : {}),
      ...(p.class === "subs" && p.google_product ? { google_product: p.google_product } : {}),
    }));
  }

  #recordDenial(url: string, detail: string): void {
    this.#registry.increment(this.#profile.id, "denials_today");
    const violation = this.#registry.sessions.recordViolation(this.#profile.id);
    const caller = violation ? ` from ${violation.session.caller}` : "";

    this.#registry.record({
      level: "warn",
      profile: this.#profile.id,
      type: "policy.denied",
      // Card G2c (worker three's rv16, P3): the denied address without its query; a Google results or Maps query holds
      // people's names and addresses, and the detail already names the host.
      msg: `${detail}${caller} (${withoutQuery(url)})`,
    });

    if (violation?.closed) {
      this.#registry.record({
        level: "warn",
        profile: this.#profile.id,
        type: "session.closed",
        msg: `session ${violation.session.id} closed after ${violation.session.violations} violations`,
      });
    }
  }

  /**
   * Section 7: record the round trip when the profile leaves a Google auth host
   * and lands back on one of its own domains, with how long it took and whether
   * it was silent.
   */
  #trackSso(url: string, reason: string): void {
    let host: string;
    try {
      host = hostKeys(url).host;
    } catch {
      return;
    }

    if (reason === "sso" || isGoogleSsoHost(host)) {
      if (!this.#sso) this.#sso = { host, from: this.#lastOwnHost, at: Date.now() };
      return;
    }

    if (reason === "own_domain") {
      const visit = this.#sso;
      this.#lastOwnHost = host;
      if (!visit) return;
      this.#sso = null;

      const durationMs = Date.now() - visit.at;
      // The classifier that can spot a password or 2FA prompt on the auth host
      // arrives with the rest of the challenge rules; until then, duration is
      // the only signal, and a long stop means a human was asked something.
      const silent = durationMs <= SILENT_ROUNDTRIP_MS;
      this.#registry.increment(this.#profile.id, "sso_roundtrips_today");
      this.#registry.record({
        level: "info",
        profile: this.#profile.id,
        type: "policy.sso_roundtrip",
        msg: `${visit.host} -> ${host}, ${silent ? "silent" : "not silent"}, ${(durationMs / 1000).toFixed(1)}s`,
      });
      return;
    }

    if (reason === "unclaimed" || reason === "google_on_anon") this.#sso = null;
  }
}
