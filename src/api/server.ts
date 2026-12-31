/**
 * Fastify routes for the daemon. At M1 that is the status contract, a read-only
 * view of the loaded config for the dashboard's config panel, and the static UI.
 * Sessions, actions, the CDP proxy, and the live-view socket arrive in later
 * milestones on the same instance.
 */
import { denyUnlessProgramOnly } from "./program-only.ts";
import { registerAskRoutes } from "./ask.ts";
import { registerHomeRoutes } from "../home/api.ts";
import { registerTailscaleRoutes } from "./tailscale-setup.ts";
import type { TailscaleSetup } from "../tailscale/setup.ts";
import { fromThisComputer, registerSignInRoutes, SIGN_IN_REDEEM_PATH, SignInCodes } from "./sign-in.ts";
import { registerPlacesRoutes } from "./places.ts";
import type { Places } from "../places/service.ts";
import { registerBrowseRoutes } from "./browse.ts";
import { registerSeatRoutes, type SeatRouteDeps } from "./seats.ts";
import { HANDOFF_PATH, registerHandoffRoute, type Handoffs } from "../seats/handoff.ts";
import { PAGE_PATH, registerPageRoute, type PageLine } from "../seats/page-line.ts";
import { registerLookRoute, type LookDeps } from "../seats/prompt-look.ts";
import { registerReadsRoutes, type PromptReads } from "../seats/prompt-reads.ts";
import { registerBridgeRoutes, type ServiceSettings } from "./bridge.ts";
import { registerPaymentsRoutes } from "./payments.ts";
import { registerComputersRoutes, turnsBody, type ComputersTurns } from "./computers.ts";
import { registerJoiningRoutes } from "./joining.ts";
import { barredBy, otherDevice, type JoiningHere } from "./whose.ts";
import { registerNodeKeysRoutes } from "./node-keys.ts";
import { Presses, type PressHere, type PressWindow } from "./press.ts";
import { pressWindow } from "./press-window.ts";
import type { NodeKeys } from "../node-keys/service.ts";
import type { LostComputers } from "../node-keys/lost.ts";
import type { PaygAccounts } from "../payments/accounts.ts";
import type { Chat } from "../payments/chat.ts";
import type { PageReader } from "../payments/pages.ts";
import type { PlanRefresh } from "../payments/plan-refresh.ts";
import type { Interpreter } from "../payments/interpret.ts";
import type { PaygSubscriptions } from "../payments/subscriptions.ts";
import type { Payments } from "../payments/service.ts";
import type { Bridge } from "../seats/bridge/index.ts";
import type { AskService } from "../ask/index.ts";
import type { HomeService } from "../home/service.ts";
import type { BrowseRunner } from "../browse/run.ts";
import type { DependencyState } from "../dependencies.ts";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import fastifyStatic from "@fastify/static";
import fastifyWebsocket from "@fastify/websocket";
import type { WebSocket } from "ws";
import { z } from "zod";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import { writeAnotherComputer, writeService, writeWithoutService } from "../config/set-owner.ts";
import { PAIRED_SERVICE, readService } from "../seats/bridge/connect.ts";
import type { ConfigStore } from "../config/store.ts";
import type { Logger } from "../logging.ts";
import { HANDED_OFF_REASON, type Registry } from "../registry/index.ts";
import type { FeedDeps } from "../feeds/store.ts";
import { decideNavigation } from "../policy/enforce.ts";
import { registerViaRoutes } from "./via.ts";
import { registerBitsinGate } from "../via/bitsin.ts";
import { registerFeedRoutes } from "./feeds.ts";
import { registerFrontPageRoutes, registerPagesRoutes, type FrontPageDeps, type PageSummary } from "./front-page.ts";
import { registerBmoretgifRoutes, type BmoretgifRouteDeps } from "./bmoretgif.ts";
import { registerTaskRoutes } from "./tasks.ts";
import { TaskLeases } from "../tasks/leases.ts";
import { registerIdleRoute, isIdlePageUrl, isLoopbackRequest } from "./idle.ts";
import { registerAwarenessRoute } from "./awareness.ts";
import { registerHoldsRoute } from "./holds.ts";
import { registerNodesRoute } from "./nodes.ts";
import { registerExtensionRoutes } from "./extension-folder.ts";
import type { ExtensionFolder } from "../extension-folder.ts";
import { registerAccountsRoutes, type AccountsPage } from "./accounts.ts";
import { registerThisMachineRoute } from "./this-machine.ts";
import type { ThisMachine } from "../this-machine/look.ts";
import type { PeerNodes } from "../holds/peer-nodes.ts";
import { arrivalOf, registerWhoAmIRoute, whoisAddress } from "./whoami.ts";
import { createReadingSessions, itemPathFor, type ReadingSessions } from "../reading/sessions.ts";
import { startRecording } from "../reading/record.ts";
import { readingPage, replayerCss, replayerBundle } from "../reading/assets.ts";
import { redactUrl } from "../recipes/index.ts";
import { looksLikeText, safeContentType } from "../reading/items.ts";
import { rewriteUrlsIn, survivingUrlsIn } from "../reading/scrub.ts";
import {
  describeGrant,
  describeReader,
  describeRefusal,
  READER_NOTE_MS,
  readerIdentity,
  readerRoute,
  REFUSAL_QUIET_MS,
  verifyIdentity,
} from "./identity.ts";
import { heldByTheSystem, type FarEndDeps } from "./far-end.ts";
import { withFooterLink } from "./footer-link.ts";
import { TicketStore, liveProfileFromPath } from "./live-ticket.ts";
import { checkDevice, readCookie } from "../via/devices.ts";
import type { StartedConsumers } from "../consumers/googlong/index.ts";
import { PacedError } from "../policy/pacing.ts";
import { pathOf, refusedAddress } from "./address.ts";
import { sentFromElsewhere } from "./own-page.ts";
import { presentedToken, tokenMatches } from "./auth.ts";
import {
  KeepaliveNotConfiguredError,
  KeepaliveClosedHereError,
  KeepaliveUnavailableError,
  runKeepalive,
} from "../keepalive/index.ts";
import {
  RefreshNotConfiguredError,
  RefreshUnavailableError,
  runRefresh,
  RefreshNotHeldError,
  RefreshNotRenewedHereError,
} from "../recipes/run.ts";
import {
  acknowledgeAttention,
  closeBreaker,
  resetProfile,
  resolveChallenge,
  startHandoffFor,
  finishHandoffFor,
  restartProfile,
  startProfile,
  stopProfile,
} from "./actions.ts";
import { fetchVersion, holdMessages, pipeToChrome, rewriteVersion } from "./cdp-proxy.ts";
import {
  LiveView,
  LiveViewError,
  LiveViewRegistry,
  mostRecentlyNavigated,
  type LiveSocket,
} from "./live-view.ts";
import { closeSession, grantSession } from "./sessions.ts";
import { BreakerOpenError, ProfileUnavailableError, runSearch, SearchProfileRawError } from "./search.ts";
import type { StatusDocument } from "./status.ts";
import type { Look } from "../home-archive/one-look.ts";
import type { Resumed } from "../home-archive/resume.ts";
import { maySleep } from "../chrome/sleep.ts";
import { openBackgroundPage } from "../chrome/background-page.ts";
import { signInPage } from "./signin-tab.ts";
import { secretsPresence } from "./secrets-presence.ts";
import { daemonSecretRefs } from "./secret-refs.ts";
export { daemonSecretRefs };
import { SecretResolver } from "../secrets/index.ts";

/**
 * The run route takes either shape: `{route, body}`, or the body alone with the
 * route inferred — `engine` names an engine, and a bare `q` is a web search.
 * Exported so the inference is testable without standing a server up.
 */
/** The name the reading cookie takes. One name; the `Path` does the scoping. */
const READING_COOKIE = "onebrowser_reading";

/** Read our cookie out of a request's header, ignoring everybody else's. */
export function readReadingCookie(header: string | undefined): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === READING_COOKIE) return rest.join("=") || undefined;
  }
  return undefined;
}

/**
 * The cookie that lets the mirror's own `<img>` elements fetch their pictures.
 *
 * **`Path` is the whole design.** Scoped to one session's assets, so the
 * browser sends it on exactly those requests and on nothing else the daemon
 * serves — and it is a *second* secret, so knowing a session id is not enough.
 * `HttpOnly` because no script needs to read it, `SameSite=Strict` because
 * nothing off-origin should ever cause these requests, and `Secure` because the
 * tablet reaches the daemon over the tailnet.
 *
 * ---
 *
 * **This deliberately diverges from how the front page solves the same problem,
 * and the difference is not taste.**
 *
 * M23's feed images are fetched by `feed.js` with `fetch` and the owner
 * token in a header, then shown as blobs. **That works because `feed.js` sets
 * every `src` itself.** Here **rrweb's replayer sets the `src`s, inside a
 * sandboxed iframe** — there is no client code in the loop to add a header, so
 * the request has to authorise itself.
 *
 * **Two mechanisms for one problem, each fitted to what its page controls.**
 * Written here because a shared rationale invites a wrong merge later — the
 * `createItemStore` lesson — and this is the same pair wearing different
 * clothes.
 */
export function readingCookie(sessionId: string, value: string, maxAge?: number): string {
  const age = maxAge === undefined ? "" : `; Max-Age=${maxAge}`;
  return (
    `${READING_COOKIE}=${value}; Path=/api/reading/${sessionId}/; ` +
    `HttpOnly; Secure; SameSite=Strict${age}`
  );
}

export function bodyForRun(payload: Record<string, unknown>): Record<string, unknown> {
  const inner = payload["body"];
  return (typeof inner === "object" && inner !== null ? inner : payload) as Record<string, unknown>;
}

export function routeForRunBody(payload: Record<string, unknown>): string {
  if (typeof payload["route"] === "string") return payload["route"];
  const body = bodyForRun(payload);
  return typeof body["engine"] === "string" ? "engine" : "search";
}



const UI_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "ui");

export interface ServerOptions {
  logger: Logger;
  configStore: ConfigStore;
  registry: Registry;
  token: string;
  version: string;
  startedAt: Date;
  /** What this daemon is running: a short git hash, or "dev". */
  build: string;
  /** Whether node_modules matches this commit's lockfile; see src/dependencies.ts. */
  dependencies?: DependencyState;
  /**
   * Reads `.env` for `/api/secrets/presence`, names and booleans only. Injected
   * so a test can point it at a fixture file; the daemon's default reads the
   * real one.
   */
  secrets?: SecretResolver;
  /**
   * How the reading proxy fetches one asset, M27.
   *
   * Injected because **the profile's own session is what must do the
   * fetching** — that is the whole reason a paywalled image resolves — and
   * because a route that needs a browser to be tested is a route that is
   * tested rarely. The CDP adapter is a separate, thin thing; this is the seam.
   */
  readingFetch?: (
    profile: string,
    url: string,
    /**
     * The page that referenced the asset. **Named rather than guessed**: the
     * fetch is made from that frame, and an `about:blank` frame's opaque origin
     * fails the load outright with no request leaving the machine.
     */
    targetId: string | null,
  ) => Promise<{ status: number; contentType: string; body: Buffer } | null>;
  /**
   * M23's read path, from `Store.feeds()`.
   *
   * Injected for the reason `readingFetch` is: a route that needs a database
   * to be tested is a route that is tested rarely. Absent means the feed
   * routes are not registered at all, which is what a daemon built without a
   * store in a test should do.
   */
  feeds?: FeedDeps;
  /** `POST /api/browse`, agentic browsing through the owner's Chrome (30 October 2026). */
  browse?: BrowseRunner;
  /** Card NU1: the question box of the machine's own owner. */
  ask?: Pick<AskService, "status" | "ask" | "fresh"> & Partial<Pick<AskService, "setUp">>;
  /** Card NU5: the box for the shared page's code. */
  home?: Pick<HomeService, "status" | "enter" | "answer" | "leave" | "removeBrowser">;
  /** Card TS1: setting up Tailscale from this computer's page. */
  tailscale?: Pick<TailscaleSetup, "look" | "switchOn" | "switchOff">;
  /** Adding a place from the page (docs/first-place.md). */
  places?: Places;
  /** Whether this copy was installed by the setup, which the box asking for the key then says (default: a download's RELEASE.json beside the program). */
  installed?: boolean;
  /** The seat catalog's routes (card r1): absent, they are not registered. */
  seats?: SeatRouteDeps;
  /** Card x1: the references the handoff extension is served by; absent, its route is not registered. */
  handoffs?: Handoffs;
  /** The page driver's line to the same extension (src/seats/page-line.ts); absent, its route is not registered. */
  pageLine?: PageLine;
  accounts?: AccountsPage;
  /** The extension's folder for a person who loads it by hand (src/extension-folder.ts); absent, the guide's routes are not registered. */
  extension?: ExtensionFolder;
  /** The one look at how the history pages are built (src/seats/prompt-look.ts); absent, its route is not registered. */
  promptLook?: LookDeps;
  /** The three trial days of reading the owner's own prompts (src/seats/prompt-reads.ts). */
  promptReads?: PromptReads;
  /** The bloomwinnow bridge's routes (card t1): absent, they are not registered. */
  bridge?: Bridge;
  /** Card N2: `programs` for a program-only node: deny by default, see api/program-only.ts. Absent, nothing changes. */
  role?: "programs";
  /** Card P1: the pay-per-use accounts (the entry form's routes); absent, they are not registered. */
  /** Whether googlong's gate lets this machine's key in; one sentence, no value (`src/home-archive/gate-check.ts`). */
  gateCheck?: () => Promise<{ ok: boolean; says: string }>;
  archiveLook?: (asked?: { now?: boolean }) => Promise<Look>;
  archiveResume?: () => Resumed;
  /** Card NK1: keys between the owner's machines; absent on a program-only node. */
  nodeKeys?: NodeKeys;
  /** Piece 1 of docs/joining.md: how the programs' turns are divided among the person's computers. */
  computers?: ComputersTurns;
  /** Whom this computer belongs with, by codes (docs/joining-ceremony.md), and the person's own devices as Tailscale names them. */
  joining?: JoiningHere;
  /** Card LC: which keys each other computer had, for the Keys page's "A computer is lost". */
  lostComputers?: LostComputers;
  /** Card TH1: what this machine lacks, for `GET /api/this-machine` (the owner's own). Absent, no route. */
  thisMachine?: () => ThisMachine | Promise<ThisMachine>;
  /** Card OL1: the other nodes' heartbeats, for `GET /api/nodes` (the owner's line). */
  peerNodes?: PeerNodes;
  payments?: { accounts: PaygAccounts; view: Payments; subscriptions: PaygSubscriptions; interpreter?: Interpreter; chat?: Chat; pages?: PageReader; refresh?: PlanRefresh; pagesDaily?: () => boolean; chatHolder?: () => Promise<{ node: string | null; url: string | null }> };
  /** M30's front page: its runner, files and block; see api/front-page.ts. */
  frontPage?: FrontPageDeps;
  /** The pages beside it, plan 6ad784c: /api/pages and /api/pages/<id>…; see front-page/pages.ts. */
  pages?: { list: () => PageSummary[]; page: (id: string) => FrontPageDeps | null };
  /** M40's bmoreTGIF: its runner, schedule and directory; see api/bmoretgif.ts. */
  bmoretgif?: BmoretgifRouteDeps;
  /** M33's task leases; the daemon's default holds them under the real data directory. */
  taskLeases?: TaskLeases;
  /** The address consumers reach the daemon on, used to build cdp_url. */
  bindAddress?: string;
  port?: number;
  /**
   * The reading sessions, when something outside the app shares them.
   *
   * **The interception shell must use this store and not its own.** A mirror
   * opened through the shell is answered by these routes — the tablet holds a
   * session id and asks `/api/reading/<id>/…` for it — so two stores would mean
   * the shell had quietly become *a separate reading path* rather than a door
   * onto this one.
   */
  readingSessions?: ReadingSessions;
  /**
   * The consumers, one listener a queue (card v1). A function rather than a
   * value because the app is built before the consumers start; null until
   * then. A consumer not configured, or switched off, has no running entry.
   */
  consumers?: () => StartedConsumers | null;
  /** Tailscale's answer for a tailnet address; the real `whois` unless a test stands one in. */
  whois?: typeof whoisAddress;
  /** What the look at the other end of a local connection stands on (far-end.ts); this computer's own unless a test stands one in. */
  farEnd?: FarEndDeps;
  /** The question on this computer's screen that a press waits for (press.ts); a test's stand-in, or the real one. */
  pressWindow?: PressWindow;
}

/** Paths that answer without a token, so the dashboard can tell "down" from "wrong token". */
const PUBLIC_API_PATHS = new Set(["/api/health"]);

/**
 * `/api/reading/<session>/item/<id>` — the only shape whose entitlement is a
 * cookie. Anchored, so nothing longer or cleverer matches.
 */
const READING_ITEM_PATH = /^\/api\/reading\/[A-Za-z0-9_-]+\/item\/[A-Za-z0-9_-]+$/;

/**
 * The `/api/` paths that prove themselves in their own handler. See the hook. The handoff route (card x1) is the third: the
 * extension in the owner's Chrome holds no token, so the route admits only this Mac, the extension's own Origin and a
 * single-use reference the runner issued for a running turn (src/seats/handoff.ts). The page driver's (src/seats/page-line.ts) admits as it does.
 */
function authenticatesItself(path: string): boolean {
  return path === "/api/reading/close" || path === HANDOFF_PATH || path === PAGE_PATH || path === SIGN_IN_REDEEM_PATH || READING_ITEM_PATH.test(path);
}

/** The most `auth.refused` lines written in a minute. */
export const REFUSAL_LINES = 60;

/** How long a reading session may go unseen before the sweep closes it. */
export const READING_IDLE_MS = 5 * 60_000;
/** How often the sweep looks. */
export const READING_SWEEP_MS = 60_000;

const searchBodySchema = z.strictObject({
  q: z.string().trim().min(1, "a query is required").max(2048),
});

const eventQuerySchema = z.strictObject({
  profile: z.string().min(1).optional(),
  type: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
  before: z.coerce.number().int().min(1).optional(),
});

/** The only resolution an owner can post; the rest are the daemon's own. */
/**
 * The two endings a person may record, M22.
 *
 * `human` is "I dealt with it": somebody signed in, or cleared the check, and
 * the session is good again. It was the only value the schema accepted.
 *
 * **`abandoned` is the one that was missing**, and the owner met the gap.
 * `anon`'s Condé Nast row is a bot check on an identity host for an account
 * `anon` does not have: nobody cleared it and nobody ever will. Pressing
 * "Resolved" would have recorded that a human dealt with it, which is false —
 * and the honest button, Acknowledge, only hid the row while leaving the
 * challenge open, so everything that asks "is there a wall here" still said
 * yes. One button lied and the other did half the job.
 *
 * The daemon could already say `abandoned` — the 24h maintenance sweep sets
 * exactly that — so the accurate word existed and only the person was unable
 * to use it. **Never repair history to flatter a fix**: the right ending for a
 * wall nobody cleared is the one that says nobody cleared it.
 */
const resolveBodySchema = z.strictObject({
  resolution: z.union([z.literal("human"), z.literal("abandoned")]),
});

/**
 * Twelve hours is the ceiling. Quiet is "give me my desk back for a bit", not a
 * way to turn the daemon off — and an entitlement left unattended for longer
 * than that would lapse anyway.
 */
const quietBodySchema = z.object({ minutes: z.number().int().min(1).max(720) });

/**
 * What a rehearsal says, on the phone and on the dashboard. Named here so the
 * words the owner reads are in one place.
 */
const REHEARSAL_DETAIL =
  "REHEARSAL: nothing is wrong. Open the live view, look at the page, tap something, press Done.";

const rehearsalBodySchema = z.object({
  profile: z.string().min(1),
  url: z.string().url().optional(),
});


const signinBodySchema = z.strictObject({
  url: z.string().url("must be an absolute http(s) URL"),
});

const sessionBodySchema = z.strictObject({
  url: z.string().min(1),
  /** A hint, validated against resolution and never trusted. */
  profile: z.string().optional(),
});

/** "Connect" and "Disconnect" (src/seats/bridge/connect.ts) on this computer's settings file. */
function pairedService(store: ConfigStore): ServiceSettings {
  return {
    read: () => readService(store.current.config.seats?.service_page ?? PAIRED_SERVICE.page),
    write: (service) => writeService(store, service),
    remove: () => writeWithoutService(store),
    current: () => store.current.config.seats?.bridge ?? null,
  };
}

export function buildApp(options: ServerOptions) {
  /**
   * The pages carry the build they were served with.
   *
   * A dashboard tab left open on a phone keeps polling and keeps looking
   * healthy, and on 6 September 2026 the owner answered a rehearsal on one
   * that had been loaded before two daemon restarts: it showed them a page, it
   * accepted a tap, and none of it reached the daemon. A page cannot tell it is
   * out of date unless it knows what it was born with, so it is stamped here
   * and compares itself against the status document.
   */
  // Card NU3: a page is also told which optional parts are set up here, so that it asks for no other: the route of a part that isn't set up answers
  // with an error, which a browser logs. Read as the page is served; a config change shows at the next load.
  const pageParts = (): string => {
    const config = options.configStore.current?.config;
    const home = config?.home?.page;
    return [config?.seats?.bridge ? "bridge" : "", config?.seats ? "catalog" : "", config?.front_page ? "front" : "", config?.payments ? "payments" : "", config?.bmoretgif ? "bmoretgif" : "", home ? "home" : "", config?.programs?.cloud_may_use_tools === true ? "lends-tools" : ""].filter(Boolean).join(" ");
  };

  // The box that asks for the key names the way in that this copy has: the setup's command and menu entry, or the script in the source.
  const installed = options.installed ?? (process.platform !== "win32" && existsSync(join(UI_ROOT, "..", "..", "..", "RELEASE.json")));
  const wayIn = (html: string): string =>
    installed ? html.replace(/<span class="open-way">[\s\S]*?<\/span>/g, '<span class="open-way">open onebrowser from the app menu or run <code>~/.local/bin/onebrowser open</code></span>') : html;

  const stamp = (html: string): string =>
    wayIn(html).replace(
      "</head>",
      `<meta name="onebrowser-build" content="${options.build}:${options.startedAt.toISOString()}">\n  <meta name="onebrowser-parts" content="${pageParts()}">\n  </head>`,
    );

  const app = Fastify({ loggerInstance: options.logger, trustProxy: false });

  // Every route as it is registered, so that a test can ask each of them without a token. Before the first route and every plugin.
  const routes = new Set<string>();
  const socketRoutes = new Set<string>();
  app.addHook("onRoute", (route) => {
    for (const method of [route.method].flat()) routes.add(`${method} ${route.url}`);
    if (route.websocket || route.wsHandler) socketRoutes.add(route.url);
  });
  app.decorate("routesRegistered", routes);
  // Before every other hook (api/address.ts).
  app.addHook("onRequest", async (request, reply) => {
    const refused = refusedAddress(request.url, request.routeOptions.url);
    if (refused) return reply.code(refused).send();
  });
  // Only a socket route is upgraded. The socket plugin accepts an upgrade on any other route registered after it, the dashboard's files among them, asks
  // for no token there, and closes what it opened only politely: the caller keeps a socket that takes 100 MiB messages.
  app.addHook("onRequest", async (request, reply) => {
    const matched = request.routeOptions.url;
    if ((request.raw as { upgrade?: boolean }).upgrade && request.headers.upgrade?.toLowerCase() === "websocket" && matched !== undefined && !socketRoutes.has(matched)) {
      return reply.code(404).send();
    }
  });
  // Card N2: a program-only node answers only the routes listed in api/program-only.ts, ahead of every other hook.
  if (options.role === "programs") denyUnlessProgramOnly(app);
  app.register(fastifyWebsocket);

  /**
   * Forms post `application/x-www-form-urlencoded`, and Fastify parses JSON and
   * nothing else, so without this every HTML form on the daemon answers 415.
   *
   * That is not hypothetical: the via banner's mode switch and Android's share
   * target both post this way, and both were broken on the first live request
   * while their tests passed — the tests sent JSON, which is what `inject`
   * does with an object payload. A test that speaks a different protocol from
   * the client is not testing the client.
   */
  app.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "string" },
    (_request, body, done) => {
      try {
        const params = new URLSearchParams(body as string);
        done(null, Object.fromEntries(params));
      } catch (error) {
        done(error as Error, undefined);
      }
    },
  );

  /** One-time tickets for the live socket; see live-ticket.ts. */
  const tickets = new TicketStore();

  /**
   * Devices this daemon has already said it accepted, M25, so the log carries
   * one line each rather than one per request.
   */
  const grantedTo = new Set<string>();
  /** When each shape of refusal was last written, so a reconnect loop is one line a minute. */
  const refusedAt = new Map<string, number>();
  let refusalMinute = 0;
  let refusalLines = 0;
  const whois = options.whois ?? whoisAddress;
  // M38: who is offered the bitsin mode, asked by via and by the front page.
  registerBitsinGate(app, {
    config: () => options.configStore.current.config,
    token: options.token,
    secrets: options.secrets ?? new SecretResolver(),
    whois,
  });

  /**
   * A listed reader, M37, or null; `auth.reader` once per login per hour. The
   * hook asks it on reader routes, and the two via handlers that sit outside
   * the hook (the entry page and the sign-in) ask it themselves.
   */
  const readerNotedAt = new Map<string, number>();
  const publicOrigin = (): string | undefined => options.configStore.current.config.daemon.public_origin;
  /** The owner by their own tailnet login, on a request none but our own pages or no page at all sent. */
  const operatorOf = (request: FastifyRequest) =>
    verifyIdentity(request, options.configStore.current.config.daemon.ui_identity.tailscale_user, whois, publicOrigin(), options.farEnd);
  const readerOf = async (request: FastifyRequest): Promise<string | null> => {
    const reader = await readerIdentity(request, options.configStore.current.config.readers, whois, publicOrigin(), options.farEnd);
    if (!reader) return null;
    const key = reader.user.trim().toLowerCase();
    const now = Date.now();
    if ((readerNotedAt.get(key) ?? 0) + READER_NOTE_MS <= now) {
      readerNotedAt.set(key, now);
      options.registry.record({ level: "info", type: "auth.reader", msg: describeReader(reader) });
    }
    return reader.user;
  };

  app.addHook("onRequest", async (request, reply) => {
    /**
     * `/via/` is guarded like the API and not like `/ui/`. A via page is fetched
     * with a profile's session and can carry a subscriber's article; the
     * dashboard's HTML carries nothing until a token reaches it.
     */
    /**
     * By the matched route or the written path, whichever says guarded. What is let through without a token, below, is asked of the written path only.
     */
    const route = request.routeOptions.url ?? "";
    const viaPath = route.startsWith("/via") || request.url.startsWith("/via");
    const guarded = route.startsWith("/api/") || request.url.startsWith("/api/") || viaPath;
    if (!guarded) return;
    const path = pathOf(request.url);
    if (PUBLIC_API_PATHS.has(path)) return;

    /**
     * A device signed in for reading gets through `/via` on its cookie, and
     * only `/via`. The cookie is not the token — see src/via/devices.ts — and
     * `/api` and the CDP proxy are unchanged: a stolen phone reads pages
     * through the profiles, which is what an unlocked phone already does, and
     * does not get a browser.
     */
    /**
     * The sign-in route authenticates itself from its own body, which is the
     * point of it: a device that has no cookie yet has no other way to prove
     * anything, and the token must not travel in the query. Guarding it here
     * would mean nothing could ever sign in.
     */
    if (path === "/via/signin") return;

    /**
     * **The two `/api/` paths that authenticate themselves, listed together.**
     *
     * Both exist because **a browser, not a person, makes the request**, and
     * neither mechanism can carry a header:
     *
     * - **`/api/reading/close`** — `navigator.sendBeacon` is always a POST and
     *   cannot set headers. It carries the owner token in its body and the
     *   handler checks it.
     * - **`/api/reading/<session>/item/<id>`** — an `<img>` inside the mirror
     *   sets no headers either, and rrweb's replayer is what sets its `src`, so
     *   there is no client code in the loop to add one. It carries a
     *   **per-session cookie** and the route checks it against that session.
     *
     * **A list of two is fine; a list nobody can find is how a third gets added
     * carelessly.** Anything added here must authenticate itself in its own
     * handler — being exempt from this hook is not being unguarded.
     */
    if (authenticatesItself(path)) return;

    /**
     * The reading close beacon authenticates from its own body, for the same
     * reason `/via/signin` does: **`navigator.sendBeacon` cannot set a header.**
     *
     * It is the only way a page being torn down can tell the daemon to stop a
     * recorder attached to a publisher's page — a `fetch` started during
     * teardown is cancelled with the document. So the token travels in the body
     * of a POST and **the handler checks it itself**; a token in the query
     * string would be a token in somebody's logs.
     *
     * Exempting it costs nothing more than that: it closes one session id and
     * reveals nothing, and an invalid token closes nothing at all.
     */
    if (path === "/api/reading/close") return;

    /**
     * The share target, for the same reason and with the same reasoning.
     *
     * Android POSTs here from the share sheet, and a device that has not signed
     * in yet has no cookie to present — which is precisely the case that must
     * keep the shared URL rather than throw it away. Letting it through costs
     * nothing: it fetches no page and reveals nothing, it only redirects, and
     * the route it redirects to is guarded. The write it can do needs a valid
     * cookie of its own.
     */
    if (path === "/via/share") return;

    /**
     * The entry page itself, for a device that has not signed in.
     *
     * This was the bug the owner hit with the phone in their hand: the
     * sign-in form lives on `/via/`, `/via/` was guarded, and so the only page
     * that can produce a cookie sat behind the cookie. There was no way in from
     * a new device at all — the form existed and was unreachable.
     *
     * Letting the bare entry page through costs nothing, because the handler
     * decides what an unsigned device sees: the form, and the pending `?url=`
     * it arrived with, and nothing else. No profile list, no fetched page, no
     * token. Everything under `/via` that can actually read a site stays
     * guarded below, `/via?url=` included — note the missing slash, which is a
     * different route that serves pages.
     */
    if (request.method === "GET" && (path === "/via/" || path === "/via/signin")) return;

    if (viaPath) {
      const cookie = readCookie(request.headers.cookie);
      /**
       * The address goes in with the check, M15. Split DNS sees a UDP packet
       * from an address and nothing else, so this is the only place the daemon
       * learns which address belongs to which signed-in device — and it learns
       * it from the same act that proves the device is signed in.
       */
      // Lax already keeps the cookie from other sites' writes, but another port of this machine counts as the same site. A form may send the origin "null".
      const elsewhere = request.method !== "GET" && (request.headers.origin !== "null" || request.headers["sec-fetch-site"] !== undefined) && sentFromElsewhere(request, publicOrigin()) !== null;
      if (!elsewhere && checkDevice(options.registry.store, options.token, cookie, request.ip)) return;
    }

    /**
     * The live socket, on a one-time ticket rather than the token in its URL.
     *
     * The dashboard holds the token in a header and exchanges it at
     * `/api/live/ticket`; the socket URL carries only the ticket, which is good
     * for thirty seconds, for this profile, and for one connection. A proxy that
     * logs the path logs something already spent.
     *
     * The bearer header still works here, for the dashboard's own fetches and
     * for anything that can set one — this narrows what a URL may carry, not
     * who may connect.
     */
    const liveProfile = liveProfileFromPath(path);
    if (liveProfile !== null) {
      const ticket = (request.query as { ticket?: unknown }).ticket;
      if (typeof ticket === "string" && tickets.consume(ticket, liveProfile)) return;
    }

    const presented = presentedToken(request.headers, request.query, path);
    if (presented === null || !tokenMatches(options.token, presented)) {
      /**
       * The owner's own device, M25 — identity instead of a token.
       *
       * Tried **after** the token and only for `/api`, never for `/via`: via
       * has its own device cookie and its own reasoning, and widening it was
       * not asked for. Consumers keep the token, because this is about a person
       * on a device rather than about a program.
       *
       * Off unless the config names an account, so this line changes nothing
       * until the owner writes one down — and then it grants only that
       * account, never mere tailnet membership. See `verifyIdentity`.
       */
      const identity = viaPath
        ? null
        : await operatorOf(request);
      if (identity) {
        /**
         * **Never a silent grant.** Once per device per daemon, because a line
         * on every request would be noise and no line at all is
         * indistinguishable from no check — which is the whole reason this is
         * checked rather than assumed.
         */
        const seen = `${identity.user}|${identity.machine ?? identity.how}`;
        if (!grantedTo.has(seen)) {
          grantedTo.add(seen);
          options.registry.record({
            level: "info",
            type: "auth.identity",
            msg: describeGrant(identity),
          });
        }
        return;
      }

      /**
       * A tailnet reader, M37: a login on `readers:`, on the front page's
       * reads and on /via only. After the owner's identity, so the
       * owner on a front-page read is still the owner in the log.
       */
      const readerPath = readerRoute(request.method, path);
      if (readerPath && (await readerOf(request))) return;

      /**
       * A browser asking for a page gets a page. JSON in the viewport is what
       * the owner saw on their phone, and it does not tell them the one
       * thing they need, which is where to sign in. It carries no token and no
       * content — only the way back to the form.
       */
      /**
       * And say that it happened, M25.
       *
       * The grant above writes a line; this wrote nothing, so a device that
       * could not get in left no trace anywhere — the owner's tablet raised
       * a token form on a tailnet the daemon had no record of refusing. The
       * shape only: which door was tried and what it said. Never the token.
       *
       * Deduplicated on the shape for a minute, because a page that reconnects
       * on a timer would otherwise write hundreds of identical lines and bury
       * the one that is not identical. A minute still shows a loop as a run of
       * lines rather than as one.
       */
      // A login header on a connection that isn't serve's own is refused for that, and said so: the token box alone would not say why.
      const typed =
        arrivalOf(request.headers as Record<string, unknown>, request.ip) === "relayed" &&
        !!request.headers["tailscale-user-login"] &&
        request.raw.socket.remotePort !== undefined &&
        !(await heldByTheSystem(request.raw.socket, options.farEnd));
      const shape = {
        // An asset read says so, 9 October 2026: "refused /via/baltimorebanner"
        // was a page read or one of its images, and the difference is the whole
        // diagnosis (the refused one that day was an ad script, not the photo).
        path:
          (request.url.split("?")[0] ?? request.url) +
          (viaPath && /[?&]as=asset(&|$)/.test(request.url) ? " (an asset)" : ""),
        arrived: arrivalOf(request.headers as Record<string, unknown>, request.ip),
        bearer: (presented === null ? "absent" : "wrong") as "absent" | "wrong",
        identity: (sentFromElsewhere(request, publicOrigin()) ?? (typed && !viaPath
          ? "not serve"
          : readerPath && options.configStore.current.config.readers.length > 0
          ? "no match"
          : viaPath
            ? "not tried"
            : options.configStore.current.config.daemon.ui_identity.tailscale_user
              ? "no match"
              : "not configured")) as "not tried" | "not configured" | "no match" | "not serve" | "host" | "page",
      };
      const key = `${shape.path}|${shape.arrived}|${shape.bearer}|${shape.identity}`;
      const now = Date.now();
      // A caller without a token chooses the path, so the shapes are as many as they like, and events are kept for good: only so many lines a minute,
      // each path cut short, and the shapes of earlier minutes forgotten.
      if (now - refusalMinute >= REFUSAL_QUIET_MS) {
        refusalMinute = now;
        refusalLines = 0;
        for (const [shaped, at] of refusedAt) if (at + REFUSAL_QUIET_MS <= now) refusedAt.delete(shaped);
      }
      if ((refusedAt.get(key) ?? 0) + REFUSAL_QUIET_MS <= now && refusalLines <= REFUSAL_LINES) {
        refusalLines += 1;
        if (refusalLines <= REFUSAL_LINES) refusedAt.set(key, now);
        options.registry.record({
          level: "warn",
          type: "auth.refused",
          msg: refusalLines <= REFUSAL_LINES ? describeRefusal({ ...shape, path: shape.path.slice(0, 200) }) : "more refusals this minute are not listed",
        });
      }

      const accept = String(request.headers.accept ?? "");
      if (accept.includes("text/html")) {
        /**
         * Where the sign-in link goes, M35 (9 October 2026): to /via/signin
         * with the story's address, when the refused request was a via read
         * of an http(s) page, so a device that signs in lands on the story
         * rather than on the empty via page. The front page's story links now
         * go through /via, and the story was being dropped here. The same
         * http(s) test /via/signin applies to its own `url`.
         */
        const [refusedPath = "", refusedQuery = ""] = request.url.split("?");
        const wanted = new URLSearchParams(refusedQuery).get("url");
        const signInHref =
          /^\/via(\/[a-z0-9][a-z0-9-]*)?$/.test(refusedPath) && wanted && /^https?:\/\//i.test(wanted)
            ? `/via/signin?url=${encodeURIComponent(wanted)}`
            : "/via/";
        await reply
          .code(401)
          .header("WWW-Authenticate", 'Bearer realm="onebrowser"')
          .type("text/html; charset=utf-8")
          .send(
            `<!doctype html><meta charset=utf-8>` +
              `<meta name=viewport content="width=device-width,initial-scale=1">` +
              `<title>onebrowser · sign in</title>` +
              `<body style="font:16px/1.5 -apple-system,BlinkMacSystemFont,sans-serif;margin:0;padding:24px;max-width:34rem">` +
              `<h1 style="font-size:1.2rem">This device is not signed in</h1>` +
              /**
               * Or it is, and the browser did not say so.
               *
               * The cookie was `SameSite=Strict` until 7 September 2026, which
               * Chrome for Android omits on any navigation that starts in
               * another app — so a device that had signed in was told it had
               * not, with nothing to suggest what would help. It is `Lax` now
               * and this should not recur, but a cookie that is present and
               * unsent looks exactly like one that was never issued, and the
               * page may as well say the useful thing.
               */
              `<p>If you have signed in here before, sign in again from this app: ` +
              `a browser does not always send a cookie it was given somewhere else.</p>` +
              `<p><a href="${signInHref}" style="color:#1a73e8">Sign in to read pages</a></p>`,
          );
        return;
      }
      await reply
        .code(401)
        .header("WWW-Authenticate", 'Bearer realm="onebrowser"')
        .send({ error: "unauthorized", message: "a valid API token is required" });
    }
  });

  /** The `:id` of whatever this route addresses. */
  const profileId = (request: FastifyRequest) => (request.params as { id: string }).id;

  app.get("/api/health", async () => ({
    ok: true,
    version: options.version,
    // The commit this process runs, already public in every page's meta tag; here
    // so a restart can be checked against the snapshot it was meant to run.
    build: options.build,
    dependencies: options.dependencies ?? "unknown",
    uptime_s: uptimeSeconds(options.startedAt),
  }));

  app.get("/api/status", async (): Promise<StatusDocument> => options.registry.status());

  // Plan section 7. One Google query on the anon profile through the daemon's
  // own connection, with pacing enforced exactly.
  app.post("/api/search", async (request, reply) => {
    const body = searchBodySchema.safeParse(request.body);
    if (!body.success) {
      return reply.code(400).send({
        error: "bad_request",
        message: 'the body must be {"q": "<query>"}',
      });
    }

    try {
      const result = await runSearch(options.registry, body.data.q);
      return reply.code(200).send(result);
    } catch (error) {
      if (error instanceof PacedError) {
        return reply
          .code(503)
          .send({ error: "paced", next_allowed_at: error.nextAllowedAt, wait_ms: error.waitMs });
      }
      if (error instanceof BreakerOpenError) {
        return reply.code(503).send({ error: "breaker_open", until: error.until });
      }
      if (error instanceof ProfileUnavailableError) {
        return reply.code(503).send({ error: "profile_unavailable", state: error.state });
      }
      if (error instanceof SearchProfileRawError) {
        return reply.code(403).send({ error: "refused", message: error.message });
      }
      options.logger.error({ err: error }, "search failed");
      return reply.code(502).send({ error: "search_failed", message: (error as Error).message });
    }
  });

  // Plan section 12 item 5: the dashboard shows the loaded profiles.yaml
  // read-only with its path, so the owner knows what to edit and can see
  // that it loaded. The status document does not carry the file, so it has its
  // own route.
  // Section 6: the status document carries the last fifty events; this pages
  // further back through the same log.
  app.get("/api/events", async (request, reply) => {
    const query = eventQuerySchema.safeParse(request.query ?? {});
    if (!query.success) {
      return reply.code(400).send({
        error: "bad_request",
        message: "profile and type are strings; limit is a number from 1 to 500",
      });
    }
    return reply.code(200).send({ events: options.registry.store.queryEvents(query.data) });
  });

  // Section 7: a caller that got 409 challenge_pending polls this rather than
  // the whole status document.
  app.get("/api/challenges/:id", async (request, reply) => {
    const challenge = options.registry.store.challenge(profileId(request));
    if (!challenge) {
      return reply.code(404).send({ error: "no_such_challenge", challenge_id: profileId(request) });
    }
    return reply.code(200).send(challenge);
  });

  /**
   * Which `.env` keys the live config refers to and whether each is present.
   * Names and booleans, never a value: see api/secrets-presence.ts.
   */
  app.get("/api/secrets/presence", async () => {
    const config = options.configStore.current.config;
    return secretsPresence(config.profiles, options.secrets ?? new SecretResolver(), daemonSecretRefs(config));
  });

  app.get("/api/config", async () => {
    const snapshot = options.configStore.current;
    return {
      file: snapshot.file,
      loaded_at: snapshot.loaded_at,
      text: snapshot.text,
      profiles: snapshot.config.profiles.map((p) => ({
        id: p.id,
        class: p.class,
        cdp_port: p.cdp_port,
      })),
    };
  });

  /* ---------- runtime actions, plan section 12 ---------- */

  app.post("/api/profiles/:id/start", async (request, reply) => {
    const result = await startProfile(options.registry, profileId(request));
    return reply.code(result.status).send(result.body);
  });

  app.post("/api/profiles/:id/stop", async (request, reply) => {
    const result = await stopProfile(options.registry, profileId(request));
    return reply.code(result.status).send(result.body);
  });

  app.post("/api/profiles/:id/restart", async (request, reply) => {
    const result = await restartProfile(options.registry, profileId(request));
    return reply.code(result.status).send(result.body);
  });

  app.post("/api/profiles/:id/reset", async (request, reply) => {
    const result = await resetProfile(options.registry, profileId(request), "operator");
    return reply.code(result.status).send(result.body);
  });

  app.post("/api/profiles/:id/breaker/close", async (request, reply) => {
    const result = closeBreaker(options.registry, profileId(request));
    return reply.code(result.status).send(result.body);
  });

  app.post("/api/challenges/:id/resolve", async (request, reply) => {
    const body = resolveBodySchema.safeParse(request.body ?? {});
    if (!body.success) {
      return reply
        .code(400)
        .send({
          error: "bad_request",
          message:
            'the body must be {"resolution": "human"} — you dealt with it — or ' +
            '{"resolution": "abandoned"} — nobody cleared this and nobody will.',
        });
    }
    const challenge = options.registry.store.challenge(profileId(request));

    /**
     * If this challenge was a hand-off, Done means "I have finished signing
     * in", which is the same thing the /handoff/done route means. The owner
     * should not have to know there are two. The hand-off goes first: it asks the profile (a keep-alive probe) whether the
     * sign-in took, and a `login_required` answer leaves the challenge open (6 December 2026), so nothing is resolved before it.
     */
    if (challenge && options.registry.handoff(challenge.profile)) {
      // Giving up on the wall claims no sign-in, so it needs no evidence and is recorded as asked before the hand-off ends.
      const abandoned = body.data.resolution === "abandoned" ? resolveChallenge(options.registry, profileId(request), "abandoned") : null;
      const finished = await finishHandoffFor(options.registry, challenge.profile, {
        probe: (profile) => runKeepalive(options.registry, profile),
      });
      if (abandoned) return reply.code(abandoned.status).send({ ...(abandoned.body as object), handoff: finished.body });
      if ((finished.body as { left_open?: string[] }).left_open) {
        return reply.code(200).send({ challenge_id: challenge.id, left_open: true, handoff: finished.body });
      }
      const result = resolveChallenge(options.registry, profileId(request), "human");
      return reply.code(result.status).send({ ...(result.body as object), handoff: finished.body });
    }

    const result = resolveChallenge(options.registry, profileId(request), body.data.resolution);
    return reply.code(result.status).send(result.body);
  });

  app.post("/api/challenges/:id/acknowledge", async (request, reply) => {
    const result = acknowledgeAttention(options.registry, profileId(request));
    return reply.code(result.status).send(result.body);
  });

  // Pulled forward from this same list in M3, because that milestone's
  // acceptance is a keep-alive visit triggered by hand.
  /**
   * M21: look at whether stopping this profile would cost it its session.
   *
   * Read-only and cheap — it opens nothing, navigates nowhere, touches no page,
   * and does not wake a sleeping profile. What it records is **two integers**:
   * how many cookies the profile holds on its own domains and how many of those
   * go when Chrome does. No value is read into anything that outlives the call.
   */
  app.post("/api/profiles/:id/sleep-check", async (request, reply) => {
    const { id } = request.params as { id: string };
    const profile = options.registry.profile(id);
    if (!profile) return reply.code(404).send({ error: "no_such_profile", profile: id });

    const shape = await options.registry.readCookieShape(id);
    if (!shape) {
      return reply.code(503).send({ error: "profile_unavailable", profile: id });
    }
    return reply.code(200).send({
      profile: id,
      total: shape.total,
      session: shape.session,
      checked_at: shape.checked_at,
      verdict: options.registry.status().profiles.find((p) => p.id === id)?.sleep,
    });
  });

  /**
   * Put a profile to sleep now, M21.
   *
   * The owner asked for this ahead of the idle timer and the reason is the
   * machine: 16 GB, swap almost full, and five Chromes holding about 400 MB RSS
   * each while three of those profiles sit idle for days between keep-alives.
   * A button gives that back today, and sleeping three real profiles by hand is
   * also the sleep-and-wake test that ought to happen before any timer does it
   * unattended.
   *
   * It calls `sleepProfile` and nothing else. Two different refusals, because
   * they mean two different things and the owner has to be able to tell them
   * apart: 409 `stays_up` is a standing fact about this profile — its cookies,
   * or their own instruction — and answering with the verdict's own words is
   * the point, since a bare "no" would send them to read the code. 409 `busy`
   * is only about this moment and will clear on its own.
   */
  app.post("/api/profiles/:id/sleep", async (request, reply) => {
    const { id } = request.params as { id: string };
    const profile = options.registry.profile(id);
    if (!profile) return reply.code(404).send({ error: "no_such_profile", profile: id });

    const supervisor = options.registry.supervisor(id);
    if (!supervisor || supervisor.state === "stopped") {
      // Already down, by sleep or by the owner's own Stop. Saying "ok" here
      // would claim this call did something; saying which it is matters,
      // because only one of the two wakes on a request.
      return reply.code(409).send({
        error: "not_running",
        profile: id,
        sleeping: options.registry.isSleeping(id),
        detail: options.registry.isSleeping(id)
          ? `${id} is already asleep`
          : `${id} is stopped; a stopped profile stays stopped until it is started`,
      });
    }

    const busy = options.registry.busyForSleep(id);
    if (busy) {
      return reply.code(409).send({ error: "busy", profile: id, detail: busy });
    }

    /**
     * And the standing question, asked against a fresh reading of the jar
     * rather than the card's last one. The card's verdict can be minutes old,
     * and a sign-in that happened in between is exactly the case where it
     * would be wrong.
     */
    const shape = await options.registry.readCookieShape(id);
    const verdict = maySleep(profile, shape);
    if (!verdict.may_sleep) {
      return reply.code(409).send({
        error: "stays_up",
        profile: id,
        reason: verdict.reason,
        detail: verdict.detail,
      });
    }

    await options.registry.sleepProfile(id, "you asked");
    return reply.code(200).send({
      profile: id,
      sleeping: true,
      reason: verdict.reason,
      detail: verdict.detail,
    });
  });

  /**
   * Wake a profile and say whether it is up, plan 9ec7901 (c): for a caller that
   * drives the Chrome itself over its debugging port, which is
   * scripts/capture-page.mjs, now that anon may sleep. It is `ensureAwake` and
   * nothing else: the same door every request goes through, so a profile the
   * owner stopped stays stopped and a handed-off one is not started.
   */
  app.post("/api/profiles/:id/wake", async (request, reply) => {
    const { id } = request.params as { id: string };
    const profile = options.registry.profile(id);
    if (!profile) return reply.code(404).send({ error: "no_such_profile", profile: id });
    if (await options.registry.ensureAwake(id)) return reply.code(200).send({ profile: id, awake: true });
    return reply.code(503).send({
      error: "profile_unavailable",
      profile: id,
      detail: options.registry.handoff(id)
        ? `${id} is handed off to your own Chrome`
        : options.registry.stoppedByOperator(id)
          ? `${id} was stopped by the owner, so it was not woken`
          : !profile.enabled
            ? `${id} is disabled`
            : `${id} could not be started`,
    });
  });

  app.post("/api/profiles/:id/keepalive", async (request, reply) => {
    const { id } = request.params as { id: string };
    const profile = options.registry.profile(id);
    if (!profile) {
      return reply.code(404).send({ error: "no_such_profile", profile: id });
    }

    try {
      const visit = await runKeepalive(options.registry, profile);
      return reply.code(200).send(visit);
    } catch (error) {
      if (error instanceof KeepaliveNotConfiguredError) {
        return reply.code(400).send({ error: "keepalive_not_configured", profile: id });
      }
      if (error instanceof KeepaliveUnavailableError) {
        return reply.code(503).send({ error: "profile_unavailable", state: error.state });
      }
      if (error instanceof KeepaliveClosedHereError) {
        return reply.code(409).send({ error: "closed_here", profile: id, site: error.site });
      }
      options.logger.error({ err: error, profile: id }, "keep-alive failed");
      return reply.code(502).send({ error: "keepalive_failed", message: (error as Error).message });
    }
  });

  const address = {
    bindAddress: options.bindAddress ?? "127.0.0.1",
    port: options.port ?? 7700,
  };
  const authority = `${address.bindAddress}:${address.port}`;

  /**
   * A challenge raised on purpose, so the owner can practise answering one.
   *
   * It has to happen inside the daemon. The first rehearsal was raised by a
   * script with its own Registry, which came up with the disabled notifier —
   * so the notification was suppressed and the owner's phone never rang,
   * while the daemon three feet away had a working notifier the whole time.
   *
   * Not on the dashboard. A button that manufactures an alert is a button
   * somebody presses by accident.
   */
  app.post("/api/challenges/rehearsal", async (request, reply) => {
    const body = rehearsalBodySchema.safeParse(request.body);
    if (!body.success) {
      return reply
        .code(400)
        .send({ error: "bad_request", message: 'the body must be {"profile": "...", "url"?: "https://..."}' });
    }

    const profile = options.registry.profile(body.data.profile);
    if (!profile) {
      return reply.code(404).send({ error: "no_such_profile", profile: body.data.profile });
    }

    const supervisor = options.registry.supervisor(profile.id);
    const browser = supervisor?.browser;
    if (!browser) {
      return reply
        .code(503)
        .send({ error: "profile_unavailable", state: supervisor?.state ?? "stopped" });
    }

    // Somewhere the profile is entitled to be: what the owner asked for, or
    // the page its keep-alive already visits, or its own first domain.
    const fallback =
      profile.class === "subs" ? (profile.keepalive?.url ?? `https://${profile.domains[0]}/`) : "https://example.com/";
    const url = body.data.url ?? fallback;

    try {
      const context = browser.contexts()[0] ?? (await browser.newContext());
      // In the background even so: the owner looks at it through the live
      // view, which picks the tab by the challenge's URL, not by which tab is
      // active — so raising the window would only move their keyboard.
      const page = await openBackgroundPage(browser, context);
      // Left open: it is the page the owner is about to be looking at.
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
    } catch (error) {
      return reply
        .code(502)
        .send({ error: "could_not_open", message: (error as Error).message });
    }

    const challenge = options.registry.raiseChallenge({
      profile: profile.id,
      kind: "login",
      url,
      title: REHEARSAL_DETAIL,
      reason: REHEARSAL_DETAIL,
      during: "rehearsal",
    });

    return reply.code(200).send({ challenge_id: challenge.id, url, raised_at: challenge.detected_at });
  });

  /**
   * One real round trip through googlong's collection, contract section 1.
   *
   * The daemon writes a health request with its own credential, its own
   * listener claims and answers it, and this returns what came back. Health
   * because it touches no browser and costs the home IP nothing; everything
   * after the claim is the same code for every route.
   *
   * It lives in the daemon rather than in a script because the daemon is the
   * only reader of the service account key, and a script that opened the key
   * to write its own request would be a second one. The script that calls this
   * holds the owner token and nothing else.
   *
   * Not on the dashboard. It writes to someone else's cloud project.
   */
  /**
   * Exchange the token, which the dashboard holds in a header, for a ticket the
   * socket URL may carry. Guarded like every other /api/ route: this is the one
   * place the token is still required, and it is required in a header.
   */
  /**
   * Is the daemon safe to stop right now?
   *
   * Asked before every restart. A restart under a reader is the same
   * interruption as a stolen keystroke — and on 7 September 2026 one landed
   * mid-article on the owner's phone, which is what this exists to stop
   * happening again.
   */
  // Card lw-restart-turns: `?waiting=1` is a restart's own ask (scripts/safe-restart.sh), after which the daemon begins nothing for 15 s that another machine can do.
  app.get<{ Querystring: { waiting?: string } }>("/api/restart-safety", async (request, reply) => {
    if (request.query.waiting === "1") options.registry.noteRestartWaits();
    return reply.send(options.registry.restartSafety());
  });

  /**
   * The reading proxy, M27: an item id in, the asset out, nothing else.
   *
   * **A client cannot name an address.** It presents a session id it was given
   * and an item id it was given, and both are random. A consuming project holds
   * the owner token and could reach this route — it has neither id, so there
   * is nothing for it to ask for. That is the door, rather than a second
   * authentication dimension invented for the occasion.
   *
   * **The same 404 for an unknown session and an unknown item**, deliberately.
   * "No such item" and "not yours" should not be distinguishable from outside,
   * or the shape of the answer becomes a way to enumerate what exists.
   */
  app.get("/api/reading/:session/item/:id", async (request, reply) => {
    const params = (request.params ?? {}) as { session?: string; id?: string };
    const session = params.session ? readingSessions.get(params.session) : null;
    const url = session && params.id ? session.items.urlFor(params.id) : null;
    if (!session || !url) {
      return reply.code(404).send({ error: "no_such_item", message: "no such item" });
    }

    /**
     * **The cookie proves entitlement to this session, and only this session.**
     *
     * Not "a cookie, anywhere on `/api/`": it is scoped by `Path` to one
     * session's assets and compared against that session's own secret, so it
     * authorises the two pictures in one article and nothing else the daemon
     * serves.
     *
     * Answered as `no_such_item`, identically to an unknown id — a request
     * without the cookie learns that there is nothing here for it and nothing
     * about whether the session exists.
     */
    const presented = readReadingCookie(request.headers.cookie);
    if (!presented || !tokenMatches(session.secret, presented)) {
      return reply.code(404).send({ error: "no_such_item", message: "no such item" });
    }

    if (!options.readingFetch) {
      return reply
        .code(503)
        .send({ error: "no_fetcher", message: "this daemon cannot fetch reading assets" });
    }

    const got = await options
      .readingFetch(session.profile, url, session.targetId)
      .catch(() => null);
    if (!got) {
      // The publisher refused, or the profile could not reach it. Said as a
      // gateway failure rather than as our own, because it is not ours.
      return reply.code(502).send({ error: "upstream", message: "the asset could not be fetched" });
    }

    /**
     * **Nothing served from here can execute as us**, whatever it turns out to
     * be. An asset arriving as `text/html` or `image/svg+xml` carries scripts,
     * and a script running on the daemon's own origin is a worse outcome than
     * any asset failing to load.
     *
     * A guarantee rather than a kind list: the response is sandboxed into an
     * opaque origin and may load nothing, and `nosniff` stops a browser
     * deciding the type for itself. **An asset that needs neither of those
     * loses nothing**, which is what makes this safe to apply to everything.
     */
    reply.header("content-security-policy", "sandbox; default-src 'none'");
    reply.header("x-content-type-options", "nosniff");

    /**
     * **The rewrite asks a question about the bytes, not about their label.**
     *
     * This was `contentType.includes("text/css")` — a kind list, in the route
     * that serves the output of a pass which refuses to keep one. CSS is not
     * the only kind that carries URLs: SVG does, and so does any HTML that
     * arrives as an asset. *The pass refuses to enumerate kinds, so the route
     * serving its bytes must refuse too.*
     *
     * So: if the bytes are text, they go through the same rewriter the payload
     * did; if they are not, they are served unchanged, because rewriting a PNG
     * would corrupt it. **Whether bytes are text is a property of the bytes**,
     * which no origin gets to mislabel.
     */
    /**
     * The type the response will claim, decided by us rather than echoed.
     * Publisher-controlled text does not reach a header writer unexamined.
     */
    const contentType = safeContentType(got.contentType);

    const rewrite = (link: string) =>
      `${itemPathFor(session.id)}${session.items.idFor(link) ?? "over-cap"}`;

    /**
     * **latin-1 rather than UTF-8**, both ways. It round-trips any byte
     * sequence, so nothing is corrupted by being read as text, and a URL is
     * made of ASCII, which is the same in both.
     */
    if (!looksLikeText(got.body)) {
      /**
       * **The binary branch is asserted rather than assumed.**
       *
       * "Binary, therefore carries no fetchable URL" was an assumption sitting
       * in a file whose whole method is to check. It is not rewritten — a PNG's
       * `tEXt` or XMP metadata routinely carries publisher URLs, nothing
       * fetches them, and rewriting would corrupt a checksum for a leak that is
       * not one. It is **recorded**, once per session, so the branch stays fast
       * and stops being blind.
       */
      const left = survivingUrlsIn(got.body.toString("latin1"), itemPathFor(session.id));
      if (left.length > 0 && !session.notedOpaqueUrl) {
        session.notedOpaqueUrl = true;
        options.registry.record({
          level: "info",
          profile: session.profile,
          type: "reading.opaque_url",
          msg:
            `an asset that is not text carried ${left.length} publisher URL(s); ` +
            `served unchanged, because rewriting bytes nothing fetches would corrupt them`,
        });
      }
      return reply.code(got.status).type(contentType).send(got.body);
    }

    const rewritten = rewriteUrlsIn(got.body.toString("latin1"), rewrite, itemPathFor(session.id));
    return reply.code(got.status).type(contentType).send(Buffer.from(rewritten, "latin1"));
  });

  app.post("/api/live/ticket", async (request, reply) => {
    const body = (request.body ?? {}) as { profile?: unknown };
    const profile = typeof body.profile === "string" ? body.profile : "";
    if (!profile || !options.registry.allProfiles().some((p) => p.id === profile)) {
      return reply.code(404).send({ error: "no_such_profile", message: "no profile by that name" });
    }
    return reply.send(tickets.issue(profile));
  });

  /**
   * Card v1: which consumer is listening. Each configured queue: its listener's state where it started (`starting`,
   * `listening`, `retrying` with the last failure), else why not (`off`, `no_credential`, `failed`). Never a
   * credential's path or contents.
   */
  app.get("/api/consumers", async () => ({ consumers: options.consumers?.()?.states() ?? [] }));

  /**
   * Card v2: prove a queue's key is limited to its named database. One document get in the project's `(default)`
   * database, which must be refused (`pass`); a document or a not-found is the fail, said as an event and an attention
   * row. Nothing read is logged or returned. Not on the dashboard: it reads in someone else's cloud project.
   */
  app.post<{ Params: { name: string } }>("/api/consumers/:name/scope", async (request, reply) => {
    const name = request.params.name;
    const settings = options.configStore.current.config.consumers[name];
    if (!settings) return reply.code(503).send({ error: "not_configured", message: `there is no consumers.${name} block in the config` });
    if (!settings.database) {
      return reply.code(409).send({ error: "no_database", message: `consumers.${name} names no database, so its queue is the project's (default) one and there is nothing to prove` });
    }
    const consumer = options.consumers?.()?.get(name) ?? null;
    if (!consumer) return reply.code(503).send({ error: "not_running", message: "the consumer is not running; see the events for why" });
    try {
      const result = await consumer.scope();
      if (!result) return reply.code(503).send({ error: "not_running", message: "this consumer's store cannot make the check" });
      return reply.code(200).send(result);
    } catch (error) {
      return reply.code(502).send({ error: "no_answer", message: (error as Error).message });
    }
  });

  app.post<{ Params: { name: string } }>("/api/consumers/:name/smoke", async (request, reply) => {
    const name = request.params.name;
    const settings = options.configStore.current.config.consumers[name];
    if (!settings) {
      return reply.code(503).send({
        error: "not_configured",
        message: `there is no consumers.${name} block in the config`,
      });
    }
    if (!settings.enabled) {
      return reply.code(503).send({
        error: "not_enabled",
        message: `consumers.${name}.enabled is false, so the daemon holds no listener`,
      });
    }

    const consumer = options.consumers?.()?.get(name) ?? null;
    if (!consumer) {
      // Enabled in the config but not running: the credential was missing at
      // start, or starting threw. The event log says which.
      return reply.code(503).send({
        error: "not_running",
        message: "the consumer is enabled but did not start; see the events for why",
      });
    }

    try {
      return reply.code(200).send(await consumer.smoke());
    } catch (error) {
      return reply.code(502).send({ error: "no_answer", message: (error as Error).message });
    }
  });

  /**
   * Run one googlong request here, without the queue.
   *
   * Engine changes could not be verified end to end from this machine. The
   * smoke route writes a `health` request and nothing else, so the only ways to
   * exercise a real engine were to add a route or to wait for googlong to send
   * one — and `params.exact` shipped broken behind exactly that gap, verified
   * by reasoning about the code that contained the bug.
   *
   * It runs the same path a claimed document takes: the profile-busy check, the
   * budget, the cache, pacing, and the same `consumer.answered` event. It does
   * not write to Firestore, because there is no document there to write back
   * to. Loopback only, on top of the owner token: this spends the daemon's
   * pacing on a real site, and nothing should be able to ask for that from the
   * tailnet.
   */
  app.post<{ Params: { name: string } }>("/api/consumers/:name/run", async (request, reply) => {
    if (!isLoopbackRequest(request)) {
      return reply.code(404).type("text/plain; charset=utf-8").send("no such route\n");
    }

    const payload = (request.body ?? {}) as Record<string, unknown>;

    /**
     * **Say what this is for.** Required, M22.
     *
     * It used to be optional, and "did not say" silently meant "work" — a
     * state with a way to say itself that nobody was obliged to use, which is
     * section 14a in the place it is least visible. On 15 September a
     * reconnaissance fetch of Wired's sign-in page went out without it, rang
     * the owner's phone, and left a row wearing `takeover` that nobody could
     * usefully clear; the machinery to make it silent and non-actionable
     * already existed and the request simply had not used it.
     *
     * Requiring it costs nothing: this route is loopback and operator-token
     * only, no cron or script in the tree calls it, and a consuming project's
     * request document cannot carry the field at all — a consumer's request is
     * work by definition. So the only callers are people, and people can say
     * what they meant.
     *
     * Impossible by construction rather than merely unlikely.
     */
    const said = payload["purpose"];
    if (said !== "work" && said !== "investigation") {
      return reply.code(400).send({
        error: "bad_request",
        message:
          'this route needs "purpose": "work" or "investigation". Investigation means the daemon ' +
          "was sent to look at a site on purpose — the wall it finds is recorded and gates, and " +
          "your phone stays quiet, because nobody wants that one cleared.",
      });
    }

    /**
     * The request is checked before the service is, and that ordering is the
     * point: "you did not say what this is for" is a fact about the payload,
     * and answering `503 not_running` to it would make a caller start a
     * consumer to find out their request was malformed.
     */
    const consumer = options.consumers?.()?.get(request.params.name) ?? null;
    if (!consumer) {
      return reply.code(503).send({
        error: "not_running",
        message: "the consumer is not running; see the events for why",
      });
    }

    const body = bodyForRun(payload);
    const route = routeForRunBody(payload);

    /**
     * Only the routes that take a query need one.
     *
     * This read "every route but health", which quietly made two routes
     * unreachable from here: `tapesearch/episode`, which names an episode, and
     * §4.8 `fetch`, which names a page. Both would have been refused for want
     * of a field neither has — and the refusal would have come from this
     * route's own convenience check rather than from the daemon, which is a
     * confusing thing to debug.
     */
    const NEEDS_QUERY = new Set(["search", "videos", "engine", "tapesearch/search"]);
    if (NEEDS_QUERY.has(route) && typeof body["q"] !== "string") {
      return reply.code(400).send({ error: "bad_request", message: 'the body needs a "q"' });
    }

    /**
     * Reconnaissance rather than work, M20's follow-up.
     *
     * Read from the payload and never from the body: a wall found because
     * somebody sent the daemon to look at a site should be recorded and should
     * gate, but should not ring the owner about something nobody wants
     * cleared. This route is loopback and operator-token only, and a consuming
     * project's request document cannot carry the field at all — `documentFrom`
     * builds a request field by field and never copies it.
     */
    const purpose = said === "investigation" ? ("investigation" as const) : undefined;
    // And it is not a body field, so it cannot arrive as one by the flat form.
    delete body["purpose"];

    try {
      const { envelope, tookMs } = await consumer.run(route, body, purpose);
      return reply.code(200).send({ route, took_ms: tookMs, envelope });
    } catch (error) {
      return reply.code(502).send({ error: "run_failed", message: (error as Error).message });
    }
  });

  /**
   * Send the owner to a sign-in page on one of their own profiles.
   *
   * Some sites cannot be logged into by a recipe, and the honest answer is not
   * a cleverer recipe. Tapesearch puts a Cloudflare check in front of its
   * identity provider; this daemon will not answer one, so the owner does it
   * themselves. This opens the page in that profile's own browser and raises a
   * login challenge, which means the notification and the live view carry them
   * to it exactly as they would for a wall the daemon ran into on its own —
   * one path for "a person is needed here", not two.
   *
   * Nothing is typed. The daemon opens the page and gets out of the way.
   */
  app.post("/api/profiles/:id/signin", async (request, reply) => {
    const body = signinBodySchema.safeParse(request.body ?? {});
    if (!body.success) {
      return reply
        .code(400)
        .send({ error: "bad_request", message: 'the body must be {"url": "https://..."}' });
    }

    const profile = options.registry.profile(profileId(request));
    if (!profile) {
      return reply.code(404).send({ error: "no_such_profile", profile: profileId(request) });
    }
    // A sign-in belongs to a profile that has something to sign in to. The anon
    // profile is signed in to nothing on purpose, and that is the point of it.
    if (profile.class !== "subs") {
      return reply
        .code(409)
        .send({ error: "not_a_subs_profile", detail: `${profile.id} is anonymous by design` });
    }

    /**
     * The same rule the navigation watch would apply a moment later, asked now
     * so the answer is a 403 with a reason rather than a silent block.
     *
     * **The daemon origin is passed, and omitting it defeated the sentence
     * above for exactly one input.** Measured by worker two:
     *
     * ```
     * without daemon:  http://127.0.0.1:7700/ui/   allowed=true   reason=unclaimed
     * with daemon:     the same                    allowed=false  reason=daemon_origin
     * ```
     *
     * `decideNavigation` takes it as an *optional parameter* and `isDaemonOrigin`
     * returns false when it is absent — **fail-open on a rule, silently.** So
     * this route said `allowed`, the navigation went ahead, and the watch
     * blocked it: the owner got a page that did not load and no reason, which
     * is precisely the outcome this call was added to prevent. Not a hole — the
     * watch does refuse it — a **diagnostic** one.
     *
     * **No `targetId`.** That field exists so the daemon may navigate its *own*
     * idle tab to its *own* idle page; a sign-in is never that, and passing one
     * would make the answer depend on which tab happened to be current.
     */
    const decision = decideNavigation(
      body.data.url,
      profile,
      options.configStore.current.config.profiles,
      options.registry.daemonOriginFor(profile.id),
    );
    if (!decision.allowed) {
      if (decision.reason === "closed_here") options.registry.noteClosed(profile.id, decision.domain ?? decision.host, "live");
      return reply.code(403).send({ error: "class_boundary", detail: decision.detail });
    }

    // The owner's press wakes a sleeping profile, as opening its live view does: on a standby every site profile is asleep. One the owner stopped stays stopped.
    await options.registry.ensureAwake(profile.id);
    const supervisor = options.registry.supervisor(profile.id);
    const browser = supervisor?.browser;
    if (!browser) {
      return reply
        .code(503)
        .send({ error: "profile_unavailable", state: supervisor?.state ?? "stopped" });
    }

    try {
      const context = browser.contexts()[0] ?? (await browser.newContext());
      // One tab at most, in the background: none when the profile's recipe is
      // about to try (its tab is the one the challenge is pointed at when it
      // hands over), and an existing one on this page before a new one. See
      // signin-tab.ts for the press that left three Facebook tabs.
      // Card GS2: a recipe that will not start for want of a value opens no tab, so this one does.
      await signInPage(browser, context, body.data.url, await options.registry.signInWillOpenPage(profile.id));
    } catch (error) {
      return reply.code(502).send({ error: "could_not_open", message: (error as Error).message });
    }

    // A profile that signs in through Google gets told so, because what the
    // owner has to do is different and the daemon types neither password.
    const site = profile.domains[0] ?? profile.id;
    const viaGoogle = profile.class === "subs" && profile.login === "google";

    const challenge = options.registry.raiseChallenge({
      profile: profile.id,
      kind: "login",
      url: body.data.url,
      title: viaGoogle ? `Sign in to ${site} with Google` : `Sign in to ${site}`,
      reason: viaGoogle
        ? `you asked to sign in to ${profile.id}; it signs in with Google, by hand`
        : `you asked to sign in to ${profile.id}`,
      during: "operator",
    });

    return reply
      .code(200)
      .send({ challenge_id: challenge.id, url: body.data.url, live_url: `/ui/live/${profile.id}` });
  });

  /**
   * Hand the browser to the owner so they can sign in to a site the daemon
   * cannot sign in to itself. See src/api/actions.ts.
   */
  app.post("/api/profiles/:id/handoff", async (request, reply) => {
    const body = (request.body ?? {}) as { url?: string };
    const result = await startHandoffFor(options.registry, profileId(request), {
      ...(typeof body.url === "string" ? { url: body.url } : {}),
    });
    return reply.code(result.status).send(result.body);
  });

  app.post("/api/profiles/:id/handoff/done", async (request, reply) => {
    const result = await finishHandoffFor(options.registry, profileId(request), {
      probe: (profile) => runKeepalive(options.registry, profile),
    });
    return reply.code(result.status).send(result.body);
  });

  /* ---------- quiet mode, plan section 8 ---------- */

  app.post("/api/quiet", async (request, reply) => {
    const body = quietBodySchema.safeParse(request.body);
    if (!body.success) {
      return reply.code(400).send({
        error: "bad_request",
        message: 'the body must be {"minutes": 1..720}',
      });
    }
    const until = options.registry.setQuiet(body.data.minutes);
    return reply.code(200).send({ quiet_until: until });
  });

  app.delete("/api/quiet", async (_request, reply) => {
    options.registry.setQuiet(null);
    return reply.code(200).send({ quiet_until: null });
  });

  app.post("/api/sessions", async (request, reply) => {
    const body = sessionBodySchema.safeParse(request.body);
    if (!body.success) {
      return reply
        .code(400)
        .send({ error: "bad_request", message: 'the body must be {"url": "https://..."}' });
    }
    const outcome = grantSession(
      options.registry,
      { ...body.data, caller: request.ip },
      address,
    );
    return reply.code(outcome.status).send(outcome.body);
  });

  app.delete("/api/sessions/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const session = closeSession(options.registry, id, "closed by the consumer");
    if (!session) return reply.code(404).send({ error: "no_such_session", session_id: id });
    return reply.code(200).send({ session_id: session.id, closed_at: session.closed_at });
  });

  registerIdleRoute(app, { registry: options.registry });
  /**
   * Who the daemon thinks a request is from, M25 — the measurement before the
   * identity design, and the honesty after it. Behind the token like every
   * other API route, so it grants nothing and cannot be used to probe.
   */
  registerWhoAmIRoute(app);
  registerAwarenessRoute(app, { registry: options.registry });
  registerHoldsRoute(app, { registry: options.registry });
  if (options.thisMachine) registerThisMachineRoute(app, { look: options.thisMachine });
  if (options.peerNodes) registerNodesRoute(app, { peers: options.peerNodes, self: () => options.configStore.current.config.node });
  if (options.feeds) registerFeedRoutes(app, options.feeds);
  if (options.browse) registerBrowseRoutes(app, options.browse);
  const operatorHere = async (request: FastifyRequest): Promise<boolean> =>
    !!(await operatorOf(request)) || arrivalOf(request.headers as Record<string, unknown>, request.ip) === "loopback";
  // One for all routes, since one window may be open at a time. A login that counts as the owner's counts here as it did.
  const presses = new Presses({
    token: options.token,
    owner: async (request) => (await operatorOf(request as FastifyRequest)) !== null,
    ...(options.joining ? { barred: (request) => barredBy(options.joining!, request) } : {}),
    window: options.pressWindow ?? pressWindow(),
    ...(options.farEnd ? { farEnd: options.farEnd } : {}),
    record: (event) => options.registry.record(event),
  });
  const pressHere: PressHere = async (request, question, gone) => {
    if (!(await operatorOf(request as FastifyRequest))) return presses.press(request, question, gone);
    const why = options.joining ? await barredBy(options.joining, request) : null;
    return why === null ? { ok: true, by: "tailscale" } : { ok: false, why };
  };
  if (options.ask) registerAskRoutes(app, options.ask, operatorHere, pressHere);
  if (options.home) registerHomeRoutes(app, options.home, operatorHere, pressHere);
  if (options.tailscale) registerTailscaleRoutes(app, options.tailscale);
  if (options.places) registerPlacesRoutes(app, options.places);
  // Card NU3b: a setup on this computer opens the dashboard signed in, and so does the extension's button. The codes are this run's alone.
  const signInCodes = new SignInCodes();
  registerSignInRoutes(app as unknown as Parameters<typeof registerSignInRoutes>[0], { token: options.token, codes: signInCodes, record: (event) => options.registry.record(event) });
  if (options.seats) registerSeatRoutes(app, { ...options.seats, operatorHere });
  if (options.handoffs) registerHandoffRoute(app, options.handoffs, undefined, options.logger);
  if (options.pageLine) registerPageRoute(app, options.pageLine, options.farEnd, () => signInCodes.issue(), () => options.extension?.offered ?? null);
  if (options.extension) registerExtensionRoutes(app, { folder: options.extension, code: () => signInCodes.issue(), operatorHere });
  if (options.accounts) registerAccountsRoutes(app, { page: options.accounts, nodes: async () => (await options.peerNodes?.list()) ?? [], operatorHere });
  if (options.promptLook) registerLookRoute(app, options.promptLook, operatorHere);
  if (options.promptReads) registerReadsRoutes(app, options.promptReads, operatorHere);
  if (options.bridge) registerBridgeRoutes(app, options.bridge, operatorHere, { counts: () => options.configStore.current.config.only_computer === true, another: () => writeAnotherComputer(options.configStore) }, options.role === "programs" ? undefined : pressHere, options.role === "programs" ? undefined : pairedService(options.configStore));
  if (options.payments) {
    // The app carries pino's logger type; the routes only need a Fastify scope.
    registerPaymentsRoutes(app as unknown as Parameters<typeof registerPaymentsRoutes>[0], options.payments, operatorHere, pressHere);
  }
  const { gateCheck } = options;
  if (gateCheck) {
    // From this machine only, with the token the hook has checked. No body is read, and the script is not the caller's to choose.
    app.post("/api/home-archive/gate-check", async (request, reply) => {
      if (arrivalOf(request.headers as Record<string, unknown>, request.ip) !== "loopback") return reply.code(403).send({ error: "forbidden", message: "this answers a request made on this machine only" });
      return reply.header("cache-control", "no-store").send(await gateCheck());
    });
  }
  const { archiveLook } = options;
  if (archiveLook) {
    // As above: from this machine only, with the token. The address asked is fixed; a caller says at most that the owner wants it now (`{"now": true}`).
    app.post("/api/home-archive/look", async (request, reply) => {
      if (arrivalOf(request.headers as Record<string, unknown>, request.ip) !== "loopback") return reply.code(403).send({ error: "forbidden", message: "this answers a request made on this machine only" });
      return reply.header("cache-control", "no-store").send(await archiveLook({ now: (request.body as { now?: unknown } | null | undefined)?.now === true }));
    });
  }
  const { archiveResume } = options;
  if (archiveResume) {
    app.post("/api/home-archive/resume", async (request, reply) => {
      if (arrivalOf(request.headers as Record<string, unknown>, request.ip) !== "loopback") return reply.code(403).send({ error: "forbidden", message: "this answers a request made on this machine only" });
      if ((request.body as { owner_said?: unknown } | null | undefined)?.owner_said !== true) return reply.code(400).send({ error: "invalid", message: "only on the owner's word: {\"owner_said\": true}" });
      return reply.header("cache-control", "no-store").send(archiveResume());
    });
  }
  const { joining, computers } = options;
  if (computers) registerComputersRoutes(app, { self: () => options.configStore.current.config.node, turns: computers, press: pressHere });
  if (joining) {
    registerJoiningRoutes(app as unknown as Parameters<typeof registerJoiningRoutes>[0], {
      joining: joining.it,
      from: async (request) => ((await operatorOf(request)) ? otherDevice(joining, request) : null),
      press: pressHere,
      ...(joining.sent ? { sent: joining.sent } : {}),
      turns: () => (computers ? turnsBody(computers, joining.it.self(), (place) => joining.it.nameOf(place)) : null),
    });
  }
  if (options.nodeKeys) {
    // `operatorHere` also takes the token on this machine, which agents hold; what is asked here beside the Tailscale login is in press.ts.
    registerNodeKeysRoutes(
      app as unknown as Parameters<typeof registerNodeKeysRoutes>[0],
      options.nodeKeys,
      presses,
      options.lostComputers,
    );
  }
  if (options.frontPage) registerFrontPageRoutes(app, options.frontPage);
  if (options.pages) registerPagesRoutes(app, options.pages);
  if (options.bmoretgif) {
    registerBmoretgifRoutes(app, {
      ...options.bmoretgif,
      /**
       * The owner, for the page's buttons: the token, or the owner's own
       * tailnet identity, the same test the hook applies to the POSTs.
       */
      isOperator: async (request) => {
        const presented = presentedToken(request.headers, request.query, request.url.split("?")[0]!);
        if (presented !== null && tokenMatches(options.token, presented)) return true;
        return (await operatorOf(request)) !== null;
      },
    });
  }
  // M33: leasing a subs profile's tab to the owner's own Claude Code session.
  registerTaskRoutes(app, options.taskLeases ?? new TaskLeases(options.registry));

  registerViaRoutes(app, {
    registry: options.registry,
    configStore: options.configStore,
    bindAddress: address.bindAddress,
    token: options.token,
    readerOf,
    ...(options.configStore.current.config.daemon.public_origin
      ? { publicOrigin: options.configStore.current.config.daemon.public_origin }
      : {}),
    ...(options.peerNodes ? { peerNodes: options.peerNodes } : {}),
  });

  /* ---------- the CDP proxy ---------- */

  const versionHandler = async (
    request: FastifyRequest,
    reply: FastifyReply,
    profileId: string,
    sessionId: string | undefined,
  ) => {
    const profile = options.registry.profile(profileId);
    if (!profile) return reply.code(404).send({ error: "no_such_profile", profile: profileId });

    const session = sessionId ? options.registry.sessions.open(sessionId) : undefined;
    if (!session || session.profile !== profileId) {
      return reply.code(403).send({ error: "no_such_session", session_id: sessionId ?? null });
    }

    try {
      const document = await fetchVersion(profile.cdp_port);
      const query = request.query as { token?: string };
      return reply.code(200).send(
        rewriteVersion(document, {
          authority,
          profile: profileId,
          sessionId: session.id,
          token: query.token,
        }),
      );
    } catch (error) {
      return reply
        .code(503)
        .send({ error: "profile_unavailable", message: (error as Error).message });
    }
  };

  // Playwright's connectOverCDP appends "/json/version/" with a trailing slash,
  // so both spellings are registered here rather than turning on Fastify's
  // global ignoreTrailingSlash, which would stop @fastify/static serving "/ui/".
  for (const suffix of ["", "/"]) {
    app.get(`/api/cdp/:profile/json/version${suffix}`, async (request, reply) =>
      versionHandler(
        request,
        reply,
        (request.params as { profile: string }).profile,
        (request.query as { session?: string }).session,
      ),
    );

    app.get(`/api/cdp/:profile/:session/json/version${suffix}`, async (request, reply) => {
      const params = request.params as { profile: string; session: string };
      return versionHandler(request, reply, params.profile, params.session);
    });
  }

  const socketHandler = (socket: WebSocket, request: FastifyRequest) => {
    // A WebSocket upgrade does not always arrive with parsed params and query,
    // so both are read defensively and the session is taken from whichever
    // carries it: the path form or the section 7 query form.
    const params = (request.params ?? {}) as { profile?: string; session?: string };
    const query = (request.query ?? {}) as { session?: string };
    const profileId = params.profile ?? urlSegment(request.url, 3) ?? "";
    const sessionId = params.session ?? query.session ?? searchParam(request.url, "session");
    const client = socket as unknown as Parameters<typeof pipeToChrome>[0]["client"];

    // Before anything is awaited. A consumer starts talking the moment the
    // socket opens, and finding Chrome's debugger URL below is an HTTP round
    // trip; a frame said in that window and not held is gone for good, and the
    // consumer waits for a reply to a command Chrome never saw.
    const holding = holdMessages(client);

    const refuse = (reason: string) => {
      options.logger.warn({ reason, profile: profileId }, "refused a CDP connection");
      holding.release();
      client.close(4001, reason);
    };

    const profile = options.registry.profile(profileId);
    if (!profile) return refuse("no such profile");

    const session = sessionId ? options.registry.sessions.open(sessionId) : undefined;
    if (!session || session.profile !== profileId) return refuse("no open session");

    void (async () => {
      let upstreamUrl: string | undefined;
      try {
        upstreamUrl = (await fetchVersion(profile.cdp_port)).webSocketDebuggerUrl;
      } catch (error) {
        return refuse(`chrome is not answering: ${(error as Error).message}`);
      }
      if (!upstreamUrl) return refuse("chrome did not offer a debugger URL");

      session.connected = true;
      options.registry.record({
        level: "info",
        profile: profile.id,
        type: "session.connected",
        msg: `${session.id} attached from ${session.caller}`,
      });

      pipeToChrome({
        client,
        upstreamUrl,
        holding,
        onClose: (reason) => {
          // Section 7: sessions also close when the proxied WebSocket drops.
          closeSession(options.registry, session.id, reason);
        },
      });
    })();
  };

  // The WebSocket routes live in their own plugin because @fastify/websocket
  // installs the onRoute hook that `websocket: true` depends on while it loads,
  // and a route declared on the root instance beforehand would never see it.
  /* ---------- the live view, plan section 11 ---------- */

  /**
   * Reading sessions, M27. Exposed for the same reason `liveViews` is: a test
   * that waits on a proxy for the fact rather than the fact is a test that
   * passes on a quiet machine.
   */
  /**
   * **One session store, shared with the interception shell.**
   *
   * Passed in when there is one, because a mirror opened through the shell must
   * be answerable by these same routes — the tablet holds a session id and asks
   * `/api/reading/<id>/…` for it, and a second store would mean the shell had
   * quietly become **a separate reading path** rather than a door onto this
   * one. *The shell must not become the only way, nor a second way, the reading
   * path works.*
   *
   * Created here when absent so every existing test and the daemon's own routes
   * are unchanged by the shell existing.
   */
  const readingSessions = options.readingSessions ?? createReadingSessions();
  app.decorate("readingSessions", readingSessions);

  /**
   * **The third layer, and the one that depends on no client behaving.**
   *
   * `pagehide` sends a beacon, which is usually right and can be lost. A
   * heartbeat knows when a tablet sleeps, and stops when it does. **Neither is
   * a promise**, so a sweep runs regardless and closes what nobody claimed.
   *
   * The numbers are arguable and are here beside the reason so the next person
   * changing one knows what it was balancing:
   *
   * - **`READING_IDLE_MS` — five minutes.** *Sessions are cheap to reopen;
   *   recorders are expensive to leave attached.* A reader whose tablet slept
   *   loses a session and gets it back in a second when they look again; a
   *   recorder nobody closed runs in a publisher's page for the life of the
   *   daemon, on a machine with 16 GB.
   * - **`READING_SWEEP_MS` — one minute.** This layer cannot be wrong, only
   *   late, and late by a minute is not worth a tighter loop.
   */
  const sweeper = setInterval(() => {
    void readingSessions.sweep(READING_IDLE_MS).catch(() => undefined);
  }, READING_SWEEP_MS);
  // A sweep must not hold Node awake by itself; it exists to tidy, not to run.
  sweeper.unref?.();
  app.addHook("onClose", async () => {
    clearInterval(sweeper);
    // Everything let go on the way down, including any recorder still attached.
    // `sweep(0)` is "unseen for no time at all", which is every session — the
    // same one path out rather than a second way to close them all.
    await readingSessions.sweep(0);
  });

  const liveViews = new LiveViewRegistry();
  /**
   * Exposed so a test can wait on **the driver claim itself**.
   *
   * There are two facts here and they are not the same one. `liveViewDetached`
   * runs in the view's own close path and drives `registry.hasLiveView`; the
   * claim is released by `liveViews.release` on the socket's `close` event,
   * below. A test waiting on the first is waiting on a proxy for the second,
   * which is exactly the kind of near-miss that makes a suite pass on a quiet
   * machine and fail on a busy one — and "it went green" would then be evidence
   * that a race did not fire rather than that it was fixed.
   *
   * Nothing in production reads this. It is here because the alternative is a
   * test that hopes, and a suite that interferes with itself is a suite whose
   * green means less than it looks like.
   */
  app.decorate("liveViews", liveViews);

  const liveHandler = async (socket: WebSocket, request: FastifyRequest) => {
    const params = (request.params ?? {}) as { profile?: string };
    const id = params.profile ?? urlSegment(request.url, 2) ?? "";
    const client = socket as unknown as LiveSocket;

    /**
     * Refuse, and write it down. A live view that never connects leaves nothing
     * in the log unless the daemon says so, and on 6 September 2026 that made
     * "the owner opened it and it failed" indistinguishable from "the
     * owner never opened it" — for a whole afternoon.
     */
    const refuse = (reason: string) => {
      options.logger.warn({ reason, profile: id }, "refused a live view");
      options.registry.record({
        level: "warn",
        profile: options.registry.profile(id) ? id : null,
        type: "live.connect_failed",
        msg: `${reason} (from ${request.ip})`,
      });
      client.close(4001, reason);
    };

    const profile = options.registry.profile(id);
    if (!profile) return refuse("no such profile");

    /**
     * Wake it first, M24.
     *
     * M21 and M11 collided the evening nine of eleven profiles started sleeping
     * at boot: `sleepProfile` stops the supervisor, so `supervisor.cdp` is gone,
     * and this refused `4001 that profile is not running` for every profile the
     * owner would actually want to read. The check had been true since M11
     * only because nothing ever stopped a profile.
     *
     * The same thing a consumer request does, and it is not a special case:
     * `ensureAwake` is the one door, it starts a rested profile in the 0.5
     * seconds measured under a real request, and it returns false for a profile
     * the owner stopped by hand — which must still refuse, because a hand
     * Stop is an instruction and opening a view is not permission to undo it.
     *
     * Safe against the ticket's thirty seconds: the ticket is consumed in the
     * upgrade hook, before this handler ever runs.
     *
     * It also marks the wake as a `request`, which is what keeps the grace rule
     * from stopping the browser ten minutes later while somebody is reading —
     * and `busyForSleep` now refuses outright while a viewer is attached.
     */
    /**
     * `look`, not the default `request`, M25. Somebody is asking to see this
     * profile, not asking it to do anything — and if a keep-alive or a consumer
     * arrives while they watch, the ranking upgrades it and the full window
     * comes back on its own. See `WakeReason`.
     */
    const awake = await options.registry.ensureAwake(id, undefined, "look");
    if (!awake) {
      return refuse(
        options.registry.handoff(id)
          ? `that profile is ${HANDED_OFF_REASON}`
          : options.registry.stoppedByOperator(id)
            ? "you stopped that profile; start it before opening the live view"
            : "that profile is not running and could not be started",
      );
    }

    const supervisor = options.registry.supervisor(id);
    if (!supervisor?.cdp) return refuse("that profile is not running");

    // Section 11: two people cannot drive at once. The newest view drives; the
    // one it replaces keeps the screen, cannot touch it, and is told why. See
    // `LiveView.demote`.
    // What this viewer came for, if anything. See `LiveViewOptions.forChallenge`.
    const came = (request.query as { challenge?: unknown } | undefined)?.challenge;
    const view = new LiveView({
      registry: options.registry,
      logger: options.logger,
      client: supervisor.cdp,
      socket: client,
      profile: id,
      readOnly: false,
      forChallenge: typeof came === "string" ? came : null,
    });
    const previous = liveViews.claimDriver(id, view);

    client.on("close", (() => liveViews.release(id, view)) as never);

    // The old driver lets go of its overrides before this one sets its own.
    // `demote` is bounded and cannot reject.
    const handedOver = previous ? previous.demote(liveViews.driverSince(id) ?? new Date().toISOString()) : Promise.resolve();
    void handedOver.then(() => view.start()).catch((error: unknown) => {
      options.logger.warn({ err: error, profile: id }, "live view could not start");
      liveViews.release(id, view);
      /**
       * **The reason is the error's own, not a fixed sentence.**
       *
       * It used to say "could not attach to a tab" whatever had happened, which
       * was true of one cause and asserted of all of them. `start()` is now
       * bounded and its timeout names the method and the elapsed time — *no
       * answer to `Target.attachToTarget` in 8003ms* — and `stop()` puts its
       * reason into the socket's close frame and into `live.closed`. So the
       * tablet says which call did not answer and the event log keeps it.
       *
       * That is the measurement this evening did not have: **a wedged CDP reply
       * and a slow one are indistinguishable until something writes down which
       * call and how long.**
       */
      const why =
        error instanceof LiveViewError ? error.message : "the live view could not be opened";
      void view.stop(why);
    });
  };

  app.register(async (instance) => {
    instance.get("/api/cdp/:profile", { websocket: true }, socketHandler);
    instance.get("/api/cdp/:profile/:session", { websocket: true }, socketHandler);
    instance.get("/api/live/:profile", { websocket: true }, liveHandler);
  });

  /**
   * The rrweb replayer, served from `node_modules` rather than vendored.
   *
   * A copy under `src/ui/` would be a second version of a pinned dependency,
   * free to drift from the one `package.json` names — and the whole reason the
   * version is pinned exactly is that this project has now been bitten by
   * building against an rrweb it had not installed. **One copy, and it is the
   * one the lockfile resolves.**
   */
  const REPLAYER = replayerBundle();
  const REPLAYER_CSS = replayerCss();
  app.get("/ui/vendor/rrweb.js", async (_request, reply) =>
    reply.type("text/javascript; charset=utf-8").send(REPLAYER),
  );
  app.get("/ui/vendor/rrweb.css", async (_request, reply) =>
    reply.type("text/css; charset=utf-8").send(REPLAYER_CSS),
  );

  /**
   * The reading view, M27 — one page for every session, so a route rather than
   * a file the static handler could find, exactly as the live view is.
   */
  app.get("/ui/reading/:session", async (_request, reply) =>
    reply.type("text/html; charset=utf-8").send(stamp(readingPage())),
  );

  /**
   * The events of one reading session.
   *
   * **404 for an unknown session and for one that has closed, identically** —
   * the same reasoning as the item route: a client learns that there is nothing
   * here and nothing about whether there ever was.
   *
   * It answers an empty list today because **nothing records yet**. That is the
   * honest state and the viewer says so on screen rather than showing an empty
   * frame: the recorder is the next piece, and a transport that pretends to
   * have data would make its absence harder to see rather than easier.
   */
  app.get("/api/reading/:session/events", async (request, reply) => {
    const params = (request.params ?? {}) as { session?: string };
    const session = params.session ? readingSessions.get(params.session) : null;
    if (!session) {
      return reply.code(404).send({ error: "no_such_session", message: "no such session" });
    }
    // Asking for events is a sign of life, so a reader who is reading does not
    // get swept out from under themselves.
    readingSessions.touch(session.id);

    /**
     * **Scrubbed before they were stored, not on the way out.**
     *
     * The recorder scrubs as it drains, so the session's buffer never holds an
     * unscrubbed event and this route has nothing left to do. A scrub here
     * would be a second place it must be right, and the second place is the one
     * somebody forgets — which is why there is no accessor for the raw stream
     * to reach in the first place.
     */
    return reply.code(200).send({
      events: session.recording?.events() ?? [],
      recording: session.recording?.recording ?? false,
      truncated: session.recording?.truncated ?? false,
    });
  });

  /**
   * Open a reading session on a profile, and start recording what it shows.
   *
   * **It records the page the profile is already on and navigates nothing.**
   * Sending a profile to an address the owner typed is M28; this is the
   * reading of a page that is already open, which is the case that exists
   * today.
   */
  app.post("/api/reading", async (request, reply) => {
    const body = (request.body ?? {}) as { profile?: unknown };
    const id = typeof body.profile === "string" ? body.profile : "";
    if (!options.registry.profile(id)) {
      return reply.code(404).send({ error: "no_such_profile", profile: id });
    }

    /**
     * `look`, for the same reason the live view uses it: somebody is asking to
     * see this profile, not asking it to do anything.
     */
    const awake = await options.registry.ensureAwake(id, undefined, "look");
    if (!awake) {
      return reply.code(503).send({
        error: "profile_unavailable",
        message: options.registry.handoff(id)
          ? `that profile is ${HANDED_OFF_REASON}`
          : options.registry.stoppedByOperator(id)
            ? "you stopped that profile; start it before reading from it"
            : "that profile is not running and could not be started",
      });
    }

    const cdp = options.registry.supervisor(id)?.cdp;
    if (!cdp) {
      return reply.code(503).send({ error: "profile_unavailable", message: "no browser to read" });
    }

    let targets: { targetInfos?: Array<{ targetId: string; type: string; title: string; url: string }> };
    try {
      targets = (await cdp.send("Target.getTargets")) as typeof targets;
    } catch {
      return reply.code(502).send({ error: "upstream", message: "the browser did not answer" });
    }

    const watch = options.registry.watcher(id);
    const chosen = mostRecentlyNavigated(
      (targets.targetInfos ?? [])
        .filter((info) => info.type === "page")
        .map((info) => ({
          target_id: info.targetId,
          title: info.title,
          url: info.url,
          active: false,
        })),
      (targetId) => watch?.lastNavigatedAt(targetId) ?? 0,
    );
    if (!chosen) {
      // Not a fault: a profile with nothing open has nothing to read, and
      // saying that is more useful than an empty mirror.
      return reply.code(409).send({ error: "nothing_open", message: "that profile has no page open" });
    }

    /**
     * **One recorder per tab, and a second asker is told so.**
     *
     * Measured, after a session opened on an already-recorded tab reported
     * `recording: true` and produced nothing for twenty seconds: **rrweb tags
     * the DOM nodes it has seen, and a second recorder on the same page emits
     * no usable snapshot.** Stopping the first one from inside the second's
     * isolated world does not help — `Page.createIsolatedWorld` gives the
     * second session its own context, so it cannot reach the first one's
     * handle, and I tried that before measuring which is why it is worth
     * writing down.
     *
     * So the second asker gets a refusal with a reason instead of a session
     * that silently shows nothing. **A stated limit is a thing somebody can
     * work around; an empty page is a thing they file a bug about.**
     */
    const already = readingSessions.readingTab(chosen.target_id);
    if (already) {
      return reply.code(409).send({
        error: "already_reading",
        message: "that page is already being read; close the other reading session first",
      });
    }

    const session = readingSessions.open(id);
    session.targetId = chosen.target_id;
    try {
      const recording = await startRecording({
        cdp,
        targetId: chosen.target_id,
        session,
        bundle: REPLAYER,
        onDrainError: (error) =>
          options.logger.warn({ err: error, profile: id }, "a reading drain failed"),
      });
      readingSessions.attachRecording(session.id, recording);
    } catch (error) {
      // The session goes with it: one that cannot record has nothing to show,
      // and leaving it open would leave the viewer waiting on events that are
      // never coming.
      await readingSessions.close(session.id);
      options.logger.warn({ err: error, profile: id }, "could not start reading");
      return reply.code(502).send({ error: "upstream", message: "could not start recording" });
    }

    options.registry.record({
      level: "info",
      profile: id,
      type: "reading.opened",
      msg: `reading ${redactUrl(chosen.url) ?? "an unnamed page"}`,
    });

    /**
     * **The idle page is not an article, and the viewer says so in words.**
     *
     * A sleeping profile's only tab is the page this daemon serves, and
     * mirroring it would show the owner a card about their own daemon where
     * they expected a piece of writing. The live view earned this lesson in
     * M24: *there is nothing wrong here — there is simply nothing open*, and a
     * white frame said neither.
     */
    const idle = isIdlePageUrl(chosen.url, options.port ?? 7700);

    return reply
      .header("set-cookie", readingCookie(session.id, session.secret))
      .code(200)
      .send({
        session: session.id,
        view: `/ui/reading/${session.id}`,
        idle,
        showing: idle ? null : (redactUrl(chosen.url) ?? null),
      });
  });

  /**
   * The viewer saying it is still there.
   *
   * **Separate from the events request on purpose**: a reader on a long article
   * may not ask for events for minutes, and a page that is open is not the same
   * fact as a page that is fetching. Both count as life; only one of them
   * happens reliably.
   */
  app.post("/api/reading/:session/heartbeat", async (request, reply) => {
    const params = (request.params ?? {}) as { session?: string };
    const session = params.session ? readingSessions.get(params.session) : null;
    if (!session) {
      return reply.code(404).send({ error: "no_such_session", message: "no such session" });
    }
    readingSessions.touch(session.id);
    return reply.code(200).send({ alive: true });
  });

  /**
   * The close beacon, which is the same close by another door.
   *
   * `sendBeacon` is always a POST and cannot carry a header, so this
   * authenticates from its body and is exempted from the header guard above.
   * **An invalid token closes nothing** and answers exactly as a missing
   * session does, so the route says nothing about which sessions exist.
   */
  app.post("/api/reading/close", async (request, reply) => {
    const body = (request.body ?? {}) as { session?: unknown; token?: unknown };
    const presented = typeof body.token === "string" ? body.token : "";
    const id = typeof body.session === "string" ? body.session : "";
    if (!presented || !tokenMatches(options.token, presented)) {
      return reply.code(404).send({ error: "no_such_session", message: "no such session" });
    }
    const session = readingSessions.get(id);
    if (!session) {
      return reply.code(404).send({ error: "no_such_session", message: "no such session" });
    }
    await readingSessions.close(session.id);
    options.registry.record({
      level: "info",
      profile: session.profile,
      type: "reading.closed",
      msg: `read for ${Math.round((Date.now() - session.openedAt) / 1000)}s (the page went away)`,
    });
    // Cleared on the way out: a browser holding a credential for a session that
    // no longer exists is a credential nothing can ever check again.
    return reply
      .header("set-cookie", readingCookie(session.id, "", 0))
      .code(200)
      .send({ closed: true });
  });

  /**
   * Close a reading session, which stops its recorder.
   *
   * **The recording must not outlive the session.** A session closed with a
   * recorder still attached is a borrowed page in somebody's room, left with
   * the lights on — so the stop runs here and in `close()`, one path out.
   */
  app.delete("/api/reading/:session", async (request, reply) => {
    const params = (request.params ?? {}) as { session?: string };
    const session = params.session ? readingSessions.get(params.session) : null;
    if (!session) {
      return reply.code(404).send({ error: "no_such_session", message: "no such session" });
    }
    await readingSessions.close(session.id);
    options.registry.record({
      level: "info",
      profile: session.profile,
      type: "reading.closed",
      msg: `read for ${Math.round((Date.now() - session.openedAt) / 1000)}s`,
    });
    return reply
      .header("set-cookie", readingCookie(session.id, "", 0))
      .code(200)
      .send({ closed: true });
  });

  // The live view is one page for every profile, so it is a route rather than a
  // file the static handler could find.
  app.get("/ui/live/:profile", async (_request, reply) =>
    reply.type("text/html; charset=utf-8").send(stamp(readFileSync(join(UI_ROOT, "live.html"), "utf8"))),
  );

  // Section 13: run a profile's refresh recipe now rather than on its schedule.
  app.post("/api/profiles/:id/refresh", async (request, reply) => {
    const id = profileId(request);
    const profile = options.registry.profile(id);
    if (!profile) return reply.code(404).send({ error: "no_such_profile", profile: id });

    try {
      const run = await runRefresh(options.registry, profile, options.logger);
      return reply.code(200).send(run);
    } catch (error) {
      if (error instanceof RefreshNotConfiguredError) {
        return reply.code(400).send({ error: "refresh_not_configured", profile: id });
      }
      if (error instanceof RefreshUnavailableError) {
        return reply.code(503).send({ error: "profile_unavailable", state: error.state });
      }
      // Card JS1b: this machine's config says it makes no renewal of this pass; nothing was started or read.
      if (error instanceof RefreshNotRenewedHereError) {
        return reply.code(409).send({ error: "not_renewed_here", profile: id, message: error.message });
      }
      // Card RF1: nothing was started or read.
      if (error instanceof RefreshNotHeldError) {
        return reply.code(409).send({ error: "not_the_holder", profile: id, holder: error.holder, message: error.message });
      }
      options.logger.error({ err: error, profile: id }, "refresh failed");
      return reply.code(502).send({ error: "refresh_failed", message: (error as Error).message });
    }
  });

  for (const path of ["/ui/", "/ui/index.html"]) {
    app.get(path, async (_request, reply) =>
      reply.type("text/html; charset=utf-8").send(withFooterLink(stamp(readFileSync(join(UI_ROOT, "index.html"), "utf8")), options.configStore.current?.config?.footer_link)),
    );
  }

  app.get("/ui/front.html", async (_request, reply) => reply.type("text/html; charset=utf-8").send(stamp(readFileSync(join(UI_ROOT, "front.html"), "utf8"))));
  // The other pages that have a box asking for the key.
  for (const page of ["payments.html", "feed.html", "bmoretgif.html", "keys.html", "chrome.html"]) {
    app.get(`/ui/${page}`, async (_request, reply) => reply.type("text/html; charset=utf-8").send(wayIn(readFileSync(join(UI_ROOT, page), "utf8"))));
  }

  app.register(fastifyStatic, { root: UI_ROOT, prefix: "/ui/", index: false });

  app.get("/", async (_request, reply) => reply.redirect("/ui/", 302));

  /**
   * `/ui` → `/ui/`, because a trailing slash is not a thing anyone types.
   *
   * Read off the screen of a tablet, verbatim:
   *
   *     {"message":"Route GET:/ui not found","error":"Not Found","statusCode":404}
   *
   * `fastifyStatic` is mounted at `prefix: "/ui/"` and the page routes are
   * registered with the slash, so **the one address a person is most likely to
   * type by hand was the only one that did not exist**. Chrome does not add the
   * slash to a path, and nobody types one on glass.
   *
   * Third time tonight the thing in the owner's way was not the feature —
   * after the daemon's own idle page and the live view arguing with itself
   * about who was driving. None of the three would have been found by a test we
   * wrote; all three were found by a person trying to use the thing from the
   * device they own.
   *
   * `/via` is not the same hole and is left alone: it answers a readable page
   * saying "No URL — add ?url=, or use the entry page", with the link, because
   * `/via?url=` is a real route that serves pages. That is an answer; this was
   * a JSON 404 at somebody holding a tablet.
   */
  app.get("/ui", async (_request, reply) => reply.redirect("/ui/", 302));

  return app;
}

/** Just enough of Fastify to hand requests to, without pinning its generics. */
export interface RoutableApp {
  ready(): PromiseLike<unknown>;
  routing(req: IncomingMessage, res: ServerResponse): void;
  /** Fastify's own server, which carries the WebSocket upgrade listener. */
  server: Server;
}

/** `/api/cdp/:profile/:session` without relying on the router having parsed it. */
function urlSegment(url: string, index: number): string | undefined {
  const path = url.split("?")[0] ?? "";
  return path.split("/").filter(Boolean)[index];
}

function searchParam(url: string, name: string): string | undefined {
  const separator = url.indexOf("?");
  if (separator === -1) return undefined;
  return new URLSearchParams(url.slice(separator + 1)).get(name) ?? undefined;
}

function uptimeSeconds(startedAt: Date): number {
  return Math.floor((Date.now() - startedAt.getTime()) / 1000);
}

/**
 * Listen on several specific addresses at once.
 *
 * Plan section 4 binds the daemon to the tailnet address and to 127.0.0.1 and
 * to nothing else. Fastify's own `listen` takes a single host, so the routing
 * function is shared across one http server per address rather than binding
 * 0.0.0.0 and filtering afterwards.
 */
export async function listenOn(
  app: RoutableApp,
  hosts: string[],
  port: number,
): Promise<Server[]> {
  await app.ready();
  const servers: Server[] = [];
  try {
    for (const host of hosts) {
      const server = createServer((req, res) => app.routing(req, res));
      // These servers are not Fastify's own, so the upgrade listener that
      // @fastify/websocket installed there has to be handed the connection.
      server.on("upgrade", (req, socket, head) => {
        // Node takes its own listener off the connection before it hands it over, and an accepted upgrade brings one of its own. For a refused one
        // there is none, so a caller who cuts the line would end the whole process with an unhandled `ECONNRESET`.
        socket.on("error", () => socket.destroy());
        app.server.emit("upgrade", req, socket, head);
        // A refused upgrade is answered like a request, and nothing else closes its connection: the plugin closes only those it saw, and the guard
        // answers before it looks. An accepted one never finishes such an answer, so it is left alone.
        // `_httpMessage` is Node's private name: a Node update could take it away without an error. test/upgrade-refused.test.ts catches that while it
        // runs on the Node we ship, so it is not one to drop.
        (socket as { _httpMessage?: ServerResponse })._httpMessage?.once("finish", () => socket.end(() => socket.destroy()));
      });
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, host, () => {
          server.removeListener("error", reject);
          resolve();
        });
      });
      servers.push(server);
    }
  } catch (error) {
    await Promise.all(servers.map(closeServer));
    throw error;
  }
  return servers;
}

export function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
    // A proxied CDP socket is long-lived by design, so waiting for it to close
    // on its own would mean the daemon never shuts down.
    server.closeAllConnections?.();
  });
}
