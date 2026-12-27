import { createServer as createHttpsServer, type Server } from "node:https";
import { createSecureContext, type SecureContext } from "node:tls";
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Logger } from "pino";
import { mintLeaf, withinConstraints, type CaPaths } from "./ca.ts";

/** Where an out-of-scope asset comes back through, on the site's own name. */
export const ASSET_PATH = "/__onebrowser/asset";

export interface FrontDeps {
  /** Domains the CA may vouch for and DNS answers for. */
  domains(): readonly string[];
  /** The daemon's own public name, served with its real certificate. */
  originName?: string;
  /** PEM paths for that name; absent means the origin is not served here. */
  originCert?: { cert: string; key: string };
  caPaths: CaPaths;
  logger: Logger;
  /**
   * Fetch one URL through the right profile and give back a page.
   *
   * The same call `/via` makes. Passed in rather than imported so this file can
   * be tested without a browser, and so there is exactly one fetcher.
   */
  fetch(
    url: string,
    options: {
      asset: boolean;
      /**
       * The request's own headers, M28.
       *
       * The shell needs `Sec-Fetch-Dest` to tell a navigation from a `fetch()`,
       * and the cookie to answer for a session — **and neither is recoverable
       * from the URL.** Passed rather than re-derived, because a fetcher that
       * reconstructs a request is a fetcher that can reconstruct it wrongly.
       */
      headers: Record<string, string>;
    },
  ): Promise<FrontResponse>;
}

export type FrontResponse =
  | { kind: "page"; html: string }
  | { kind: "asset"; body: Buffer; contentType: string }
  /**
   * A response from one of the daemon's **own** routes, forwarded verbatim.
   *
   * M28: under the interception shell the mirror's origin is the publisher's
   * name, so its requests for our routes arrive here. They are answered by the
   * daemon and passed back with their own status and type — **not translated
   * into `page` or `asset`**, because a 404 that arrives as a 200 with an error
   * body is a lie the tablet cannot see through.
   */
  | { kind: "raw"; status: number; contentType: string; body: Buffer; headers?: Record<string, string> }
  | { kind: "refused"; status: number; reason: string };

export async function contextFor(
  servername: string,
  deps: FrontDeps,
  cache: Map<string, SecureContext> = new Map(),
): Promise<SecureContext | null> {
  const name = servername.toLowerCase().replace(/\.$/, "");
  const held = cache.get(name);
  if (held) return held;

  if (deps.originName && name === deps.originName.toLowerCase() && deps.originCert) {
    const context = createSecureContext({
      cert: readFileSync(deps.originCert.cert),
      key: readFileSync(deps.originCert.key),
    });
    cache.set(name, context);
    return context;
  }

  if (!withinConstraints(name, deps.domains())) return null;

  const leaf = await mintLeaf(name, deps.domains(), deps.caPaths);
  const context = createSecureContext({ cert: leaf.cert, key: leaf.key });
  cache.set(name, context);
  return context;
}

/**
 * The URL a request is really asking for.
 *
 * The Host header is the site's own name because that is what the phone
 * resolved and what the certificate says; the path and query are the site's.
 * Reassembling them is how a request that arrived at the mini becomes a request
 * for the site.
 */
export function targetFor(request: IncomingMessage): string | null {
  const host = (request.headers.host ?? "").split(":")[0]?.toLowerCase();
  if (!host) return null;
  const path = request.url ?? "/";
  try {
    return new URL(path, `https://${host}`).toString();
  } catch {
    return null;
  }
}

/** An out-of-scope asset, coming back through a path on the site's own name. */
export function assetTarget(request: IncomingMessage): string | null {
  const path = request.url ?? "";
  if (!path.startsWith(`${ASSET_PATH}?`)) return null;
  const query = new URLSearchParams(path.slice(path.indexOf("?") + 1));
  const url = query.get("url");
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export async function handle(
  request: IncomingMessage,
  response: ServerResponse,
  deps: FrontDeps,
): Promise<void> {
  const asset = assetTarget(request);
  const target = asset ?? targetFor(request);
  if (!target) {
    response.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
    response.end("no host\n");
    return;
  }

  try {
    const result = await deps.fetch(target, {
      asset: asset !== null,
      headers: Object.fromEntries(
        Object.entries(request.headers).map(([name, value]) => [
          name,
          Array.isArray(value) ? (value[0] ?? "") : (value ?? ""),
        ]),
      ),
    });
    if (result.kind === "refused") {
      response.writeHead(result.status, { "content-type": "text/plain; charset=utf-8" });
      response.end(`${result.reason}\n`);
      return;
    }
    if (result.kind === "asset") {
      response.writeHead(200, { "content-type": result.contentType });
      response.end(result.body);
      return;
    }
    if (result.kind === "raw") {
      response.writeHead(result.status, {
        "content-type": result.contentType,
        ...(result.headers ?? {}),
      });
      response.end(result.body);
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(result.html);
  } catch (error) {
    deps.logger.warn({ err: error, target }, "the tls front could not serve a request");
    response.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
    response.end("could not fetch that\n");
  }
}

export interface Front {
  readonly port: number;
  stop(): Promise<void>;
}

export async function startFront(
  deps: FrontDeps,
  options: { port: number; address?: string },
): Promise<Front> {
  const cache = new Map<string, SecureContext>();

  const server: Server = createHttpsServer(
    {
      SNICallback: (servername, callback) => {
        void contextFor(servername, deps, cache)
          .then((context) => {
            if (context) return callback(null, context);
            deps.logger.debug({ servername }, "no certificate for that name");
            callback(new Error(`no certificate for ${servername}`));
          })
          .catch((error: unknown) => callback(error as Error));
      },
    },
    (request, response) => {
      void handle(request, response, deps);
    },
  );

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, options.address, () => resolve());
  });
  const port = (server.address() as { port: number }).port;
  deps.logger.info({ port }, "tls front listening");

  return {
    port,
    async stop() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
