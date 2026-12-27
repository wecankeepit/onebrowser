/**
 * Wiring the split-DNS pieces together, M15 phase 1.
 *
 * The CA, the responder and the TLS front each know one thing and nothing about
 * each other; this is where they meet the daemon. Kept apart from `main.ts`
 * because "start two listeners if the config asks" is a decision with several
 * ways to decline, and each of them deserves saying out loud.
 *
 * Both listeners are off by default. They bind ports on the owner's machine
 * and answer for names the daemon does not own.
 */
import type { Logger } from "pino";
import type { Registry } from "./registry/index.ts";
import { caPaths, ensureCa, permittedDomains } from "./tls/ca.ts";
import { startResponder, type Responder } from "./dns/responder.ts";
import { startFront, type Front, type FrontResponse } from "./tls/front.ts";
import { TYPE_A } from "./dns/wire.ts";
import { fetchVia } from "./via/fetch.ts";
import { decideShellRequest, readingAnswer } from "./reading/front.ts";
import type { ReadingSessions } from "./reading/sessions.ts";
import { resolveProfile } from "./policy/resolve.ts";

export interface SplitDnsSettings {
  dns: { enabled: boolean; port: number; ttl_seconds: number };
  tls: { enabled: boolean; port: number; origin_cert?: string; origin_key?: string };
}

export interface SplitDns {
  readonly dnsPort: number | null;
  readonly tlsPort: number | null;
  stop(): Promise<void>;
}

export async function startSplitDns(options: {
  settings: SplitDnsSettings;
  registry: Registry;
  bindAddress: string;
  logger: Logger;
  /**
   * M28's shell, when the daemon is wired for it.
   *
   * Absent means the old behaviour — the via path's rewriter — so a daemon
   * that has not been given a reading path still serves pages under the site's
   * own name exactly as before. **The shell is an addition to this listener,
   * not a replacement for it.**
   */
  shell?: ShellDeps;
}): Promise<SplitDns> {
  const { settings, registry, logger } = options;
  const nothing: SplitDns = { dnsPort: null, tlsPort: null, async stop() {} };
  if (!settings.dns.enabled && !settings.tls.enabled) return nothing;

  const domains = () => permittedDomains(registry.allProfiles());
  if (domains().length === 0) {
    logger.warn("split dns is enabled but no profile claims any domain; nothing to answer for");
    return nothing;
  }

  /**
   * The CA exists before either listener does, because both need it and
   * because a CA that appears halfway through is a CA the owner has not
   * installed. Outgrowing it is said once, loudly: a new root means
   * reinstalling on every device, which is theirs to schedule.
   */
  const ca = await ensureCa(domains(), caPaths());
  if (ca.outgrown) {
    logger.warn(
      { permitted: ca.permitted, configured: domains() },
      "the CA was built for fewer domains than the config now claims; " +
        "names outside it will not get a certificate until the root is regenerated and reinstalled",
    );
  }

  let responder: Responder | null = null;
  let front: Front | null = null;

  if (settings.dns.enabled) {
    responder = await startResponder(
      {
        domains,
        modeFor: (address) => registry.store.viaDeviceModeForAddress(address),
        // Only A for now: the mini's tailnet v4 address is what Tailscale gives
        // every device, and answering AAAA with something wrong is worse than
        // answering it with nothing.
        selfAddress: (type) => (type === TYPE_A ? options.bindAddress : null),
        ttlSeconds: settings.dns.ttl_seconds,
        logger,
      },
      { port: settings.dns.port, address: options.bindAddress },
    );
  }

  if (settings.tls.enabled) {
    front = await startFront(
      {
        domains: () => ca.permitted,
        originName: registry.config.daemon.public_origin
          ? new URL(registry.config.daemon.public_origin).hostname
          : undefined,
        originCert:
          settings.tls.origin_cert && settings.tls.origin_key
            ? { cert: settings.tls.origin_cert, key: settings.tls.origin_key }
            : undefined,
        caPaths: caPaths(),
        logger,
        fetch: (url, { asset, headers }) =>
          options.shell
            ? throughShell(url, headers ?? {}, options.shell, registry)
            : serve(registry, url, asset, ca.permitted),
      },
      { port: settings.tls.port, address: options.bindAddress },
    );
  }

  return {
    dnsPort: responder?.port ?? null,
    tlsPort: front?.port ?? null,
    async stop() {
      await responder?.stop();
      await front?.stop();
    },
  };
}

/**
 * One request, through the same fetcher `/via` uses.
 *
 * Deliberately not a second path to a page: the profile comes from the same
 * resolver, the fetch from the same function, so pacing, enforcement and the
 * challenge handling are the ones already tested. What differs is only the
 * rewriting — under split DNS the page is served under the site's own name, so
 * in-scope links need no rewriting at all.
 */
async function serve(
  registry: Registry,
  url: string,
  asset: boolean,
  inScope: readonly string[],
): Promise<FrontResponse> {
  let profileId: string;
  try {
    profileId = resolveProfile(url, registry.allProfiles()).profile;
  } catch (error) {
    return { kind: "refused", status: 403, reason: (error as Error).message };
  }
  const profile = registry.profile(profileId);
  if (!profile) return { kind: "refused", status: 503, reason: `no ${profileId} profile` };

  const outcome = await fetchVia(registry, profile, url, {
    mode: "split",
    inScope,
    asset,
  });

  switch (outcome.kind) {
    case "page":
      return { kind: "page", html: outcome.html };
    case "challenge":
      return {
        kind: "refused",
        status: 503,
        reason: `${outcome.site} needs the owner; take it over in the live view`,
      };
    case "print":
    case "thin":
      // M38's bitsin outcomes; split DNS never asks for that view.
      return { kind: "refused", status: 500, reason: "an unexpected view" };
    default:
      return { kind: "refused", status: outcome.status, reason: outcome.reason };
  }
}


/**
 * What the interception shell needs from the daemon to answer a request.
 *
 * **Deliberately four small things rather than the daemon itself.** The shell
 * decides, navigates, and forwards; it cannot reach anything it was not handed,
 * which is what keeps *the interception layer may never make an upstream
 * request of its own* a property of the wiring rather than a promise.
 */
export interface ShellDeps {
  /** The one session store — the daemon's own, never a second. */
  sessions: ReadingSessions;
  /** The reserved prefix, from `readingPrefix()`. */
  prefix: string;
  /** Drive the claiming profile to a URL and begin recording it. */
  open(profile: string, url: string): Promise<{ id: string }>;
  /** Answer one of the daemon's own routes, for a path the prefix claimed. */
  ownRoute(path: string, headers: Record<string, string>): Promise<{
    status: number;
    contentType: string;
    body: Buffer;
  }>;
  /** The viewer page, already prepared for the shell's origin. */
  viewerHtml(sessionId: string): string;
  /** The `Set-Cookie` that lets the mirror's own `<img>` fetch its pictures. */
  cookieFor?(sessionId: string): string;
}

/**
 * One request arriving under a claimed name.
 *
 * Three answers and only one of them moves a browser — see
 * `decideShellRequest` for why a stale poll and a subresource are refused
 * rather than mirrored.
 */
export async function throughShell(
  url: string,
  headers: Record<string, string>,
  shell: ShellDeps,
  registry: Registry,
): Promise<FrontResponse> {
  const decision = decideShellRequest(url, headers, (id) => shell.sessions.get(id) !== null, shell.prefix);

  if (decision.kind === "refuse") {
    return { kind: "refused", status: decision.status, reason: decision.reason };
  }

  if (decision.kind === "ours") {
    /**
     * **The daemon authenticates its own forward.**
     *
     * These routes are behind the owner token and the tablet's request
     * carries none — it carries the *prefix*, which is the capability, and a
     * live session id, which is the other. `decideShellRequest` has already
     * decided this is ours on those two facts, and both are unguessable.
     *
     * So the token is added here, by the daemon, to a request it has already
     * authorised — **not forwarded from the tablet, which never has it.** And
     * it reaches strictly less than the token would: the decision admits the
     * reading routes and the viewer's own files and nothing else.
     */
    // Our own route, under the publisher's name. Forwarded verbatim: a 404 that
    // arrived as a 200 would be a lie the tablet cannot see through.
    /**
     * **Stripped only when it is there.**
     *
     * Two kinds of request are ours: the viewer's own files and routes, which
     * carry the reserved prefix, and the mirror's asset URLs, which are written
     * by the scrubber and **carry no prefix at all.** Slicing unconditionally
     * cut thirty-three characters off the front of a path that never had them,
     * and Fastify answered 404 for a route it had never been asked about —
     * while every diagnostic upstream said the session was known, the cookie
     * matched and the item resolved. *The request was fine; the path I built
     * from it was not.*
     */
    const asked = new URL(url);
    const reserved = `/${shell.prefix}`;
    const path =
      (asked.pathname.startsWith(`${reserved}/`) ? asked.pathname.slice(reserved.length) : asked.pathname) +
      asked.search;
    const answered = await shell.ownRoute(path, headers);
    return { kind: "raw", ...answered };
  }

  const answer = await readingAnswer(decision.url, {
    profiles: () => registry.allProfiles(),
    sessions: shell.sessions,
    open: async (profile, target) => {
      const opened = await shell.open(profile, target);
      const session = shell.sessions.get(opened.id);
      if (!session) throw new Error("the reading session went away as it opened");
      return session;
    },
    viewerHtml: shell.viewerHtml,
  });

  if (answer.kind !== "page") {
    return { kind: "refused", status: answer.status, reason: answer.reason };
  }

  /**
   * **The mirror carries the session's cookie, because nothing else can.**
   *
   * Served from the daemon, `POST /api/reading` sets it on its own response and
   * the tablet keeps it. **Under the shell the session is opened by the daemon,
   * server-side, so there is no response to the tablet to set it on** — except
   * this one, the page itself.
   *
   * Without it the mirror renders and every picture 401s, which is exactly the
   * state M27 was in before the cookie existed.
   */
  return {
    kind: "raw",
    status: 200,
    contentType: "text/html; charset=utf-8",
    body: Buffer.from(answer.html, "utf8"),
    headers: shell.cookieFor ? { "set-cookie": shell.cookieFor(answer.sessionId) } : {},
  };
}
