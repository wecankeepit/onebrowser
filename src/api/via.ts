/**
 * The via reading proxy's routes, plan section 14 (M11).
 *
 * **Route shape, and why it is not the plan's literal `/via/<profile>/<url>`.**
 * A URL as a path segment has to be percent-encoded, and every layer between
 * the phone and Fastify feels entitled to normalise a path: `//` collapses,
 * `%2F` is decoded by some proxies and not others, and a `..` in a site's path
 * would be resolved away before the route ever saw it. The query form has none
 * of those hazards, and a rewritten link built by string concatenation is
 * obviously correct rather than nearly correct. So:
 *
 *   GET /via/<profile>?url=<percent-encoded>   one page through that profile
 *   GET /via?url=<percent-encoded>             the resolver picks the profile
 *   GET /via/                                  the entry page
 *
 * The manager left the shape to this side; `docs/api.md` documents it.
 */
import { pagesOf } from "../front-page/pages.ts";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { Registry } from "../registry/index.ts";
import type { ConfigStore } from "../config/store.ts";
import { fetchVia, fetchViaAsset, ASSET_CACHE_S } from "../via/fetch.ts";
import { peerNodes } from "../holds/peers.ts";
import { closedHeldWords, closedPageWords } from "../policy/closed-here.ts";
import { registrableOf, resolveProfile, UnusableUrlError } from "../policy/resolve.ts";
import {
  bitsinAccess,
  bitsinGateFor,
  bitsinOffPage,
  bitsinThinPage,
  deliverToBitsin,
  NOT_A_BITSIN_READER,
  publicationFor,
  viaLinks,
  type BitsinAccess,
} from "../via/bitsin.ts";
import { tokenMatches } from "./auth.ts";
import { issueDevice, setCookieHeader, readCookie, checkDevice } from "../via/devices.ts";
import { arrivalFor, confirmMarks } from "../via/arrival.ts";
import { assetAnswer, viaHeaders } from "../via/policy.ts";
import { heldBody, peerNamed, storyThere } from "../via/held.ts";
import type { PeerNodes } from "../holds/peer-nodes.ts";

/** Fastify hands a header back as a string or an array; take the first. */
function firstHeader(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export interface ViaOptions {
  registry: Registry;
  configStore: ConfigStore;
  bindAddress?: string;
  /** Only to check what a device presents when signing in; never sent out. */
  token: string;
  /** `daemon.public_origin`, when `tailscale serve` fronts this. */
  publicOrigin?: string;
  /**
   * The request's login when it is on `readers:`, M37, else null. The entry
   * page and the sign-in sit outside the auth hook, so they ask themselves.
   */
  readerOf?: (request: FastifyRequest) => Promise<string | null>;
  /** Card VL1: the other machines, for the link to a story whose site another one holds. Absent, that page has no link. */
  peerNodes?: Pick<PeerNodes, "list">;
}

const escape = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** A page rather than JSON: whatever goes wrong, a reader is looking at it. */
function page(title: string, body: string): string {
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<meta name="color-scheme" content="light dark"><title>${escape(title)}</title>` +
    `<style>body{font:16px/1.5 -apple-system,BlinkMacSystemFont,sans-serif;margin:0;padding:24px;` +
    `max-width:34rem}h1{font-size:1.2rem}a{color:#1a73e8}form{display:grid;gap:12px;margin-top:18px}` +
    `input,select,button{font:inherit;padding:10px}</style></head><body>${body}</body></html>`
  );
}

/** `app` is the daemon's Fastify instance; typed loosely so this file does not
 * have to restate the server's whole generic signature. */
/**
 * One press to go in, one to come out, and the direction decided by where it is
 * pressed rather than by remembering which state you are in.
 *
 * Off the daemon: open this page through the proxy. On a via page: switch the
 * device to direct and jump to the real URL. It is the owner's own
 * bookmarklet running in their own browser — not the site's script running on
 * a via page, which remains impossible.
 */
function bookmarklet(origin: string): string {
  const source =
    `javascript:(function(){` +
    `var d=${JSON.stringify(origin)};` +
    `if(location.origin===d){` +
    // On a via page: the real URL is the one we were asked to fetch.
    `var u=new URLSearchParams(location.search).get('url');` +
    `if(!u){location.href=d+'/via/';return;}` +
    `fetch(d+'/via/mode',{method:'POST',credentials:'same-origin',` +
    `headers:{'content-type':'application/x-www-form-urlencoded'},body:'mode=direct'})` +
    `.then(function(){location.href=u;});` +
    `}else{location.href=d+'/via?url='+encodeURIComponent(location.href);}` +
    `})()`;

  const escaped = source
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

  return (
    `<h2>One press in, one press out</h2>` +
    `<p>Drag this to your bookmarks bar, or copy it into a bookmark's address:</p>` +
    `<p><a href="${escaped}" style="font-weight:600">Read via onebrowser</a></p>` +
    `<textarea readonly rows="4" style="width:100%;font:12px ui-monospace,monospace">${escaped}</textarea>` +
    `<p style="opacity:.75">On any page, it opens that page through onebrowser. On a page you ` +
    `are already reading through onebrowser, it takes you out to the real site and leaves ` +
    `links normal until you come back in.</p>` +
    `<p style="opacity:.75"><strong>Desktop Chrome:</strong> drag the link to the bookmarks ` +
    `bar. <strong>iOS Safari:</strong> bookmark any page, then edit the bookmark and paste ` +
    `the text above over its address.</p>`
  );
}

/**
 * Two ways in on Android, because the obvious one has a catch.
 *
 * Chrome on Android has no bookmarks bar and will not run a bookmarklet from
 * the bookmarks list. The only way it fires is to type the bookmark's *name*
 * into the address bar and choose it from the suggestions — so the name has to
 * be short and unlike anything else, or the suggestion never surfaces.
 *
 * The site-search entry is the better gesture for a URL already on the
 * clipboard, and needs no bookmarklet at all.
 */
function androidRecipe(origin: string): string {
  return (
    `<h2>On Android</h2>` +
    `<p><strong>The bookmarklet.</strong> Save it as a bookmark named <code>via</code>. ` +
    `Chrome on Android will not run a bookmarklet from the bookmarks list — type ` +
    `<code>via</code> in the address bar and pick it from the suggestions. Keep the name ` +
    `short and unusual or the suggestion will not surface.</p>` +
    `<p><strong>Or a search keyword</strong>, which needs no bookmarklet and is the better ` +
    `gesture when a URL is already on the clipboard:</p>` +
    `<ol style="opacity:.85">` +
    `<li>Chrome → Settings → Search engine → Site search → Add.</li>` +
    `<li>URL: <code>${origin}/via?url=%s</code></li>` +
    `<li>Shortcut: <code>via</code> (any keyword you will remember).</li>` +
    `</ol>` +
    `<p style="opacity:.75">Then type <code>via</code>, space, paste the URL, enter. ` +
    `Coming back out is the switch in the banner, which works everywhere.</p>`
  );
}

/**
 * Where this daemon is, for anything that has to be written down and used
 * later — a bookmarklet pasted into a bookmark, a manifest Chrome matches
 * exactly.
 *
 * The configured origin wins over the request's Host. Behind `tailscale serve`
 * the Host is whatever the proxy passes along, and a manifest whose `scope`
 * does not match the origin exactly makes the install button do nothing, with
 * no error anywhere.
 */
/**
 * Everything this daemon answers on. Both are refused as via targets: asking
 * the proxy to fetch itself is a loop at best, and at worst it is asking it to
 * fetch `/api` with the reader's own cookie already attached.
 */
function selfNames(options: ViaOptions): string[] {
  return [options.bindAddress, options.publicOrigin].filter((v): v is string => Boolean(v));
}

function originFor(request: FastifyRequest, options: ViaOptions): string {
  if (options.publicOrigin) return options.publicOrigin.replace(/\/$/, "");
  return `http://${String(request.headers.host ?? options.bindAddress ?? "127.0.0.1")}`;
}

/** The first http(s) URL in a shared string, or null. */
export function urlFromShared(...values: (string | undefined)[]): string | null {
  for (const value of values) {
    if (!value) continue;
    const match = /https?:\/\/[^\s<>"']+/.exec(value);
    if (match) return match[0];
  }
  return null;
}

export function registerViaRoutes(
  app: {
    get: (path: string, handler: (request: FastifyRequest, reply: FastifyReply) => unknown) => unknown;
    post: (path: string, handler: (request: FastifyRequest, reply: FastifyReply) => unknown) => unknown;
    addHook: (
      name: "onSend",
      hook: (request: FastifyRequest, reply: FastifyReply, payload: unknown) => Promise<unknown>,
    ) => unknown;
  },
  options: ViaOptions,
): void {
  const { registry } = options;
  const marks = confirmMarks();

  /**
   * One place for every answer under `/via`, whatever sent it: these routes,
   * the sign-in hook's refusal, the not-found and error answers. By the route
   * matched, so an address spelled another way is covered too.
   */
  app.addHook("onSend", async (request, reply, payload) => {
    if ((request.routeOptions.url ?? "").startsWith("/via") || request.url.startsWith("/via")) {
      for (const [name, value] of Object.entries(viaHeaders(reply.getHeader("content-type")))) {
        reply.header(name, value);
      }
    }
    return payload;
  });

  /**
   * The sign-in form, and nothing else.
   *
   * What a device that has never signed in is allowed to see. It has to be
   * reachable without a cookie — the owner hit exactly this with the phone
   * in their hand, a JSON 401 on the only page that can produce a cookie — and
   * it has to give away nothing while it is: no profile names, no bookmarklet
   * carrying the origin, no page content. A pending share survives it, because
   * losing what they shared is the thing this whole flow exists to avoid.
   */
  const signInOnly = (pending: string | null): string =>
    page(
      "onebrowser · sign in",
      `<h1>Sign in to read pages</h1>` +
        (pending
          ? `<p>Signing in will open <strong>${escape(new URL(pending).hostname)}</strong>.</p>`
          : `<p>This device has not been signed in yet.</p>`) +
        `<form method="post" action="/via/signin">` +
        (pending ? `<input type="hidden" name="url" value="${escape(pending)}">` : "") +
        `<input name="token" type="password" placeholder="owner token" required ` +
        `autocomplete="current-password"><button type="submit">Sign in this device</button>` +
        `</form>` +
        `<p style="opacity:.7">Signing in stores a cookie for this device only. It reads ` +
        `pages through the profiles; it does not reach the API or a browser.</p>`,
    );

  const readerOf = options.readerOf ?? (async () => null);

  /** The reading cookie, the token in its header, or a login on `readers:`: a reader this machine knows. */
  const recognised = async (request: FastifyRequest): Promise<boolean> => {
    if (checkDevice(options.registry.store, options.token, readCookie(request.headers.cookie))) return true;
    const header = request.headers.authorization;
    const bearer = typeof header === "string" ? header.replace(/^Bearer\s+/i, "").trim() : "";
    if (bearer.length > 0 && tokenMatches(options.token, bearer)) return true;
    return (await readerOf(request)) !== null;
  };

  /**
   * The sign-in for a listed reader, M37: no token box, one button. The
   * cookie is issued on the identity the POST derives again, not on anything
   * this form carries.
   */
  const rememberOnly = (pending: string | null, login: string): string =>
    page(
      "onebrowser · sign in",
      `<h1>Read pages on this device</h1>` +
        `<p>Tailscale says this is <strong>${escape(login)}</strong>, who may read here.</p>` +
        (pending ? `<p>It will open <strong>${escape(new URL(pending).hostname)}</strong>.</p>` : "") +
        `<form method="post" action="/via/signin">` +
        (pending ? `<input type="hidden" name="url" value="${escape(pending)}">` : "") +
        `<button type="submit">Remember this device</button>` +
        `</form>` +
        `<p style="opacity:.7">Remembering stores a cookie for this device only, so it can read ` +
        `from apps that do not pass through Tailscale's sign-in. It does not reach the API or a browser.</p>`,
    );

  /** GET on the sign-in route, for anyone who arrives at it directly. */
  app.get("/via/signin", async (request, reply) => {
    const shared = (request.query as { url?: string }).url;
    const pending = shared && /^https?:\/\//i.test(shared) ? shared : null;
    const reader = await readerOf(request);
    return reply
      .type("text/html; charset=utf-8")
      .send(reader ? rememberOnly(pending, reader) : signInOnly(pending));
  });

  /** The entry page: a URL, a profile, and something a phone can bookmark. */
  app.get("/via/", async (request, reply) => {
    /**
     * Whatever address the owner reached this page on — the tailnet name,
     * an IP, whatever their phone has bookmarked. The bookmarklet has to point
     * back at the same one, because it is the one that works from where they
     * are and the one their cookie belongs to.
     */
    const origin = originFor(request, options);
    // A share that arrived before this device signed in; kept so one sign-in
    // finishes what they started rather than losing it.
    const shared = (request.query as { url?: string }).url;
    const pending = shared && /^https?:\/\//i.test(shared) ? shared : null;

    /**
     * This route is deliberately outside the auth hook so a new device can
     * reach the form, which means the handler is the thing standing between an
     * unsigned device and the rest of the page. Everything below this line is
     * for a device that has proved something.
     */
    const cookie = readCookie(request.headers.cookie);
    const signedIn =
      checkDevice(options.registry.store, options.token, cookie) ||
      (() => {
        const header = request.headers.authorization;
        const bearer = typeof header === "string" ? header.replace(/^Bearer\s+/i, "").trim() : "";
        return bearer.length > 0 && tokenMatches(options.token, bearer);
      })();
    // A listed reader, M37, reads on identity with or without a cookie.
    const reader = await readerOf(request);
    if (!signedIn && !reader) {
      return reply.code(200).type("text/html; charset=utf-8").send(signInOnly(pending));
    }

    const profiles = registry
      .allProfiles()
      .filter((p) => p.enabled)
      .map((p) => `<option value="${escape(p.id)}">${escape(p.id)}</option>`)
      .join("");

    return reply.type("text/html; charset=utf-8").send(
      page(
        "onebrowser · via",
        `<h1>Read a page through onebrowser</h1>` +
          `<p>The mini fetches it with a profile's session and serves you the rendered ` +
          `document. Nothing on the page runs on your device.</p>` +
          bookmarklet(origin) +
          androidRecipe(origin) +
          (pending
            ? `<p><strong>Sign in to finish opening that page.</strong></p>` +
              `<form method="get" action="/via" style="margin-bottom:18px">` +
              `<input type="hidden" name="url" value="${escape(pending)}">` +
              `<button type="submit">Open ${escape(new URL(pending).hostname)}</button></form>`
            : "") +
          (reader
            ? `<form method="post" action="/via/signin"><button type="submit">Remember this device</button></form>` +
              `<p style="opacity:.7">Reading as ${escape(reader)}. Remembering stores`
            : `<form method="post" action="/via/signin">` +
              `<input name="token" type="password" placeholder="owner token" required ` +
              `autocomplete="current-password"><button type="submit">Sign in this device</button>` +
              `</form>` +
              `<p style="opacity:.7">Signing in stores`) +
          ` a cookie for this device only. It reads ` +
          `pages through the profiles; it does not reach the API or a browser.</p>` +
          `<form method="get" action="/via">` +
          `<input name="url" type="url" inputmode="url" placeholder="https://…" required ` +
          `autocomplete="off" autocapitalize="off" spellcheck="false">` +
          `<select name="profile"><option value="">pick the profile for me</option>${profiles}</select>` +
          `<button type="submit">Open</button></form>`,
      ),
    );
  });

  const serve = async (
    request: FastifyRequest,
    reply: FastifyReply,
    profileHint: string | undefined,
  ) => {
    const target = (request.query as { url?: string }).url;
    if (!target) {
      return reply
        .code(400)
        .type("text/html; charset=utf-8")
        .send(page("via", `<h1>No URL</h1><p>Add <code>?url=</code>, or use <a href="/via/">the entry page</a>.</p>`));
    }

    /**
     * Where this navigation came from, now that the cookie is `Lax`.
     *
     * Strict used to stop a link on somebody else's page spending pacing inside
     * a signed-in profile. It also stopped the owner's own share sheet, so it
     * had to go; the rule lives here instead, where it can ask rather than fail
     * silently. `confirmed` carries back the mark our own question made, since
     * anybody can write a `confirmed` into a link.
     */
    const asAsset = (request.query as { as?: string }).as === "asset";
    const where = profileHint ? `/via/${encodeURIComponent(profileHint)}` : "/via";
    const question = `${where} ${String(target)}`;
    const arrival = arrivalFor(
      firstHeader(request.headers["sec-fetch-site"]),
      firstHeader(request.headers["user-agent"]),
    );
    if (arrival === "confirm" && !marks.take((request.query as { confirmed?: unknown }).confirmed, question)) {
      // Nobody can answer a question put inside an <img>.
      if (asAsset) return reply.code(403).type("text/plain; charset=utf-8").send("open the page this belongs to");
      let host = target;
      try {
        host = new URL(target).hostname;
      } catch {
        // Not a URL we can name; the guard below will refuse it anyway, and the
        // confirm page is still the honest thing to show first.
      }
      return reply.code(200).type("text/html; charset=utf-8").send(
        page(
          "via · open this?",
          `<h1>Open ${escape(host)}?</h1>` +
            `<p>This link came from another page. Reading it through onebrowser ` +
            `uses one of the profiles, so it asks first.</p>` +
            `<form method="get" action="${escape(where)}">` +
            `<input type="hidden" name="url" value="${escape(target)}">` +
            `<input type="hidden" name="confirmed" value="${marks.issue(question)}">` +
            // M36: a reader view asked for is a reader view confirmed.
            // M38: and a bitsin one, a bitsin one.
            (["reader", "bitsin"].includes(String((request.query as { view?: string }).view))
              ? `<input type="hidden" name="view" value="${escape(String((request.query as { view?: string }).view))}">`
              : "") +
            `<button type="submit">Open ${escape(host)}</button></form>` +
            `<p style="opacity:.7"><a href="${escape(target)}" rel="noreferrer noopener">Open it directly instead</a></p>`,
        ),
      );
    }

    /**
     * The profile is resolved exactly as a session's is — same function, same
     * answer — so `/via/` cannot become a second, laxer way to decide which
     * browser fetches a URL.
     */
    let profileId = profileHint;
    if (!profileId) {
      try {
        profileId = resolveProfile(target, registry.allProfiles()).profile;
      } catch (error) {
        const detail = error instanceof UnusableUrlError ? "that is not a URL" : (error as Error).message;
        return reply.code(400).type("text/html; charset=utf-8").send(page("via", `<h1>No</h1><p>${escape(detail)}</p>`));
      }
    }

    const profile = registry.profile(profileId);
    if (!profile) {
      return reply
        .code(404)
        .type("text/html; charset=utf-8")
        .send(page("via", `<h1>No such profile</h1><p>${escape(profileId)}</p>`));
    }

    /**
     * An asset is fetched with the profile's cookies and no navigation, so a
     * page with forty images stays one page load rather than forty-one. The
     * rewriter marks them; see src/via/rewrite.ts.
     */
    if (asAsset) {
      const asset = await fetchViaAsset(registry, profile, target, {
        daemonAddress: selfNames(options),
      });
      if (asset.kind === "asset") {
        const answer = assetAnswer(asset.contentType, firstHeader(request.headers["sec-fetch-dest"]));
        if (!answer.send) return reply.code(answer.status).type("text/plain; charset=utf-8").send(answer.reason);
        return reply
          .type(answer.contentType)
          .header("cache-control", `private, max-age=${ASSET_CACHE_S}`)
          .send(asset.body);
      }
      // A broken image is better than an error page inside an <img>.
      return reply.code(asset.status).type("text/plain; charset=utf-8").send(asset.reason);
    }

    /**
     * Entering through `/via` means "in", so the mode is reset to `via` on the
     * way. The bookmarklet leans on that: pressing it anywhere off the daemon
     * lands here, and the owner gets reading mode back without a second
     * gesture. Following a link inside a via page carries a profile in the path
     * and leaves the mode alone.
     */
    const cookie = readCookie(request.headers.cookie);
    if (cookie && !profileHint) registry.store.setViaDeviceMode(cookie, "via");
    const mode = cookie ? (registry.store.viaDeviceMode(cookie) as "via" | "direct") : "via";

    // M36: `view=reader` asks for the reader view; anything else is the mirror.
    const asked = (request.query as { view?: string }).view;
    let view: "reader" | "bitsin" | undefined = asked === "reader" ? "reader" : undefined;
    const viaPrefix = `/via/${encodeURIComponent(profile.id)}`;
    const back = viaLinks(viaPrefix, target);

    /**
     * M38: `view=bitsin` is the reader view printed and sent to bitsin, for the
     * token holder and the tailnet logins on `bitsin.readers` only. With the
     * mode off it says so; anybody else gets the reader view with a line
     * saying why, rather than a refusal that drops the story they tapped.
     */
    let note: string | undefined;
    if (asked === "bitsin") {
      const gate = bitsinGateFor(request);
      const answer: BitsinAccess = gate ? await bitsinAccess(request, gate) : { allowed: false, why: "off" };
      if (!answer.allowed && answer.why === "off") {
        return reply.code(404).type("text/html; charset=utf-8").send(bitsinOffPage(back.reader));
      }
      if (answer.allowed) {
        view = "bitsin";
      } else {
        view = "reader";
        note = NOT_A_BITSIN_READER;
      }
    }

    // Every page's sources (plan 6ad784c), the front page's first.
    const sources = pagesOf(options.configStore.current.config).flatMap((page) => page.block.sources);
    const startedAt = Date.now();
    const outcome = await fetchVia(registry, profile, target, {
      mode,
      daemonAddress: selfNames(options),
      ...(view ? { view } : {}),
      ...(note ? { note } : {}),
      ...(view === "bitsin" ? { publication: (url: string) => publicationFor(url, sources, registrableOf) } : {}),
    });

    if (outcome.kind === "page") {
      return reply.type("text/html; charset=utf-8").send(outcome.html);
    }

    if (outcome.kind === "thin") {
      const links = viaLinks(viaPrefix, outcome.url);
      return reply.code(422).type("text/html; charset=utf-8").send(bitsinThinPage(links.mirror, links.reader));
    }

    if (outcome.kind === "print") {
      const delivered = await deliverToBitsin({
        printed: outcome,
        viaPrefix,
        sources,
        gate: bitsinGateFor(request),
        record: (event) => registry.record({ ...event, profile: profile.id }),
        startedAt,
      });
      if (delivered.status === 303) return reply.code(303).header("location", delivered.location).send();
      return reply.code(502).type("text/html; charset=utf-8").send(delivered.html);
    }

    if (outcome.kind === "refused" && outcome.closed) {
      // Card CS1: this machine's config does not open the site; nothing was woken or opened. The page says so, and where to go: the machine that holds the profile now (card VL1's
      // link, only for a reader this machine recognises, and only while that machine is alive and says an address), the other machine, or the publisher itself.
      const self = options.configStore.current.config.node;
      const holder = options.registry.holds?.livingHolderDocument(profile.id)?.holder ?? null;
      const peer = holder !== null && (await recognised(request)) ? await peerNamed(options.peerNodes, holder) : null;
      const there = storyThere(peer, profileHint, target, asked);
      const others = peerNodes(options.configStore.current.config.holds.peers).filter((name) => name !== self);
      const words = there !== null && holder !== null ? closedHeldWords(self, holder) : closedPageWords(self, others);
      return reply
        .code(403)
        .type("text/html; charset=utf-8")
        .header("cache-control", "no-store")
        .header("referrer-policy", "no-referrer")
        .send(
          page(
            "via · closed here",
            `<h1>${escape(outcome.closed.site)} is closed here</h1>` +
              `<p>${escape(words)}</p>` +
              (there !== null && holder !== null ? `<p><a href="${escape(there)}" rel="noreferrer noopener">Open this story on ${escape(holder)}</a></p>` : "") +
              `<p><a href="${escape(target)}" rel="noreferrer noopener">Open it at the publisher</a></p>`,
          ),
        );
    }

    if (outcome.kind === "challenge") {
      /**
       * Never the challenge page itself. Solving a bot check inside a document
       * with no scripts cannot work, and inviting the owner to try wastes
       * their time at the moment they have least of it.
       */
      return reply
        .code(409)
        .type("text/html; charset=utf-8")
        .send(
          page(
            "via · a wall",
            `<h1>${escape(outcome.site)} wants something first</h1>` +
              `<p>The <strong>${escape(outcome.profile)}</strong> profile hit a wall fetching that page. ` +
              `via cannot answer it — nothing on a via page runs — so this needs the live view.</p>` +
              `<p><a href="/ui/live/${encodeURIComponent(outcome.profile)}">Open the live view</a></p>` +
              `<p><a href="${escape(target)}" rel="noreferrer noopener">Open it directly instead</a></p>`,
          ),
        );
    }

    if (outcome.kind === "unavailable" && outcome.held) {
      /**
       * Card VL1: another machine holds the site. One link to the same story there, only for a reader this machine recognises (the auth hook
       * has let nobody else this far; asked again here because the link is another machine's address), and the reader's own to follow.
       */
      const { holder, until } = outcome.held;
      const peer = holder !== null && (await recognised(request)) ? await peerNamed(options.peerNodes, holder) : null;
      const body = heldBody({
        host: new URL(target).hostname,
        self: options.configStore.current.config.node,
        holder,
        alive: peer?.alive ?? null,
        href: storyThere(peer, profileHint, target, asked),
        until,
        now: Date.now(),
      });
      return reply
        .code(outcome.status)
        .type("text/html; charset=utf-8")
        .header("cache-control", "no-store")
        .header("referrer-policy", "no-referrer")
        .send(page("via", body));
    }

    return reply
      .code(outcome.status)
      .type("text/html; charset=utf-8")
      .send(page("via", `<h1>Not fetched</h1><p>${escape(outcome.reason)}</p>` +
        `<p><a href="/via/">Try another page</a></p>`));
  };

  /**
   * Sign this device in for reading. The token arrives in the body and never in
   * the query, so it does not reach request logs, history, or a referrer — the
   * reason `src/api/auth.ts` refuses query tokens everywhere a header is
   * possible.
   */
  app.post("/via/signin", async (request, reply) => {
    const body = (request.body ?? {}) as { token?: string; label?: string };
    /**
     * The body for a phone typing it in, the header for the dashboard, which
     * already holds it. Never the query: that is the rule this whole cookie
     * exists to keep.
     */
    const header = request.headers.authorization;
    const fromHeader = typeof header === "string" ? header.replace(/^Bearer\s+/i, "").trim() : "";
    const presented = (typeof body.token === "string" ? body.token.trim() : "") || fromHeader;
    const tokenOk = presented.length > 0 && tokenMatches(options.token, presented);
    /**
     * Or a listed reader, M37, derived from the request as the hook derives it
     * and never from the body. A wrong token is still a wrong token: the reader
     * path is for a form with no token box, so it only applies with none.
     */
    const reader = tokenOk || presented ? null : await readerOf(request);
    if (!tokenOk && !reader) {
      return reply
        .code(401)
        .type("text/html; charset=utf-8")
        .send(page("via", `<h1>No</h1><p>That is not the token.</p><p><a href="/via/">Back</a></p>`));
    }

    const id = issueDevice(
      options.registry.store,
      options.token,
      typeof body.label === "string" ? body.label : reader ? `reader ${reader}` : undefined,
    );
    /**
     * They arrived from a share, or from a link they could not open. One
     * sign-in should finish it rather than leave them on a page that says
     * "signed in" and makes them go back for the thing they wanted.
     */
    const wanted = (request.body as { url?: string }).url;
    if (typeof wanted === "string" && /^https?:\/\//i.test(wanted)) {
      return reply
        .code(303)
        .header("set-cookie", setCookieHeader(id, options.publicOrigin))
        .header("location", `/via?url=${encodeURIComponent(wanted)}`)
        .send();
    }

    return reply
      .header("set-cookie", setCookieHeader(id, options.publicOrigin))
      .type("text/html; charset=utf-8")
      .send(
        page(
          "via · signed in",
          `<h1>This device can read now</h1>` +
            `<p>It stays signed in for six months of use. Rotating the owner token signs ` +
            `every device out at once.</p><p><a href="/via/">Open a page</a></p>`,
        ),
      );
  });

  /**
   * Switch this device between reading through the proxy and browsing normally.
   *
   * Cookie-authenticated and body-only: a device that has not signed in cannot
   * change anything, and the mode never travels in a URL where it would be
   * bookmarked, shared or logged by accident.
   */
  app.post("/via/mode", async (request, reply) => {
    const cookie = readCookie(request.headers.cookie);
    if (!cookie || !registry.store.viaDeviceFingerprint(cookie)) {
      return reply
        .code(401)
        .type("text/html; charset=utf-8")
        .send(page("via", `<h1>No</h1><p>This device has not signed in.</p>`));
    }

    const body = (request.body ?? {}) as { mode?: string; return?: string };
    const mode = body.mode === "direct" ? "direct" : "via";
    registry.store.setViaDeviceMode(cookie, mode);

    // Only back to somewhere on this daemon: a redirect target from a request
    // body is exactly the shape of an open redirect.
    const back = typeof body.return === "string" && body.return.startsWith("/via") ? body.return : "/via/";
    return reply.code(303).header("location", back).send();
  });

  /**
   * The manifest, served only when there is an https origin to install from.
   *
   * A browser will not install a web app outside a secure context, and will not
   * offer a share target for one it has not installed. Advertising a manifest
   * on the plain-http address would put an install option in front of the
   * owner that cannot complete — worse than not offering it, because they
   * would reasonably spend a while working out why.
   */
  app.get("/manifest.webmanifest", async (request, reply) => {
    if (!options.publicOrigin) {
      return reply
        .code(404)
        .type("text/plain; charset=utf-8")
        .send("no public origin is configured, so this cannot be installed");
    }

    const origin = originFor(request, options);
    return reply.type("application/manifest+json").send({
      name: "onebrowser via",
      short_name: "via",
      description: "Read a page through one of the mini's signed-in browsers.",
      // Chrome matches these against the origin exactly; a mismatch is an
      // install button that silently does nothing.
      start_url: `${origin}/via/`,
      scope: `${origin}/via/`,
      display: "standalone",
      background_color: "#111111",
      theme_color: "#111111",
      share_target: {
        action: `${origin}/via/share`,
        method: "POST",
        enctype: "application/x-www-form-urlencoded",
        // Android hands the URL over under different names depending on the
        // app; `/via/share` reads all three.
        params: { url: "url", text: "text", title: "title" },
      },
    });
  });

  /**
   * Where Android's share sheet lands.
   *
   * Many apps share "Some headline https://…" as one string in `text` rather
   * than putting the link in `url`, so all three fields are searched. Handling
   * only `url` is the version that passes a test and fails from half the apps
   * the owner would actually share from.
   */
  app.post("/via/share", async (request, reply) => {
    const body = (request.body ?? {}) as { url?: string; text?: string; title?: string };
    const target = urlFromShared(body.url, body.text, body.title);

    if (!target) {
      return reply
        .code(400)
        .type("text/html; charset=utf-8")
        .send(
          page(
            "via",
            `<h1>No link in that</h1><p>What was shared had no web address in it.</p>` +
              `<p><a href="/via/">Open a page instead</a></p>`,
          ),
        );
    }

    const cookie = readCookie(request.headers.cookie);
    if (!cookie || !registry.store.viaDeviceFingerprint(cookie)) {
      /**
       * Not signed in yet. Rather than refusing and losing what they shared,
       * hand them the sign-in with the URL kept, so one sign-in finishes the
       * share they already started.
       */
      return reply
        .code(303)
        .header("location", `/via/?url=${encodeURIComponent(target)}`)
        .send();
    }

    registry.store.setViaDeviceMode(cookie, "via");
    return reply.code(303).header("location", `/via?url=${encodeURIComponent(target)}`).send();
  });

  app.get("/via", async (request, reply) => serve(request, reply, undefined));
  app.get("/via/:profile", async (request, reply) =>
    serve(request, reply, (request.params as { profile: string }).profile),
  );
}
