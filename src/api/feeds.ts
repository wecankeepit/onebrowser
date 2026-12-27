/**
 * M23: the front page's two routes.
 *
 * `GET /api/feed` is the merged stream — a card per item, newest first, with a
 * per-source filter. `GET /api/feed/image/:token` is the picture.
 *
 * **Neither route can name an address.** The stream carries `hasImage` and no
 * URL, because `forClient` in `src/feeds/store.ts` has nowhere to put one; the
 * picture is asked for by token, which resolves to something a publisher put
 * in a feed on a row that is the owner's own. That is what stops this
 * becoming an open relay on the tailnet, and it holds **because there is no
 * address to leak rather than because a handler remembers to drop one.**
 *
 * Both sit behind the daemon's token like everything else under `/api/`, via
 * the `onRequest` hook in `server.ts`. There is no separate consumer identity
 * to fence off: a consumer authenticates with the same token, and these routes
 * perform no profile action for it to borrow — they read rows the poller wrote.
 *
 * **Dependencies are injected rather than reached for**, the same seam and the
 * same reason as `readingFetch`: a route that needs a database to be tested is
 * a route that is tested rarely. The composition root owns the handle.
 */
import type { FastifyReply, FastifyRequest } from "fastify";
import type { FeedDeps } from "../feeds/store.ts";

export type { FeedDeps };

/**
 * The most cards one request may ask for.
 *
 * The owner's seven feeds hold about 200 items between them, so this is the
 * whole corpus and then some. It is a bound rather than a page size: an
 * unbounded `limit` on a growing table is a request that gets slower for ever.
 */
export const MAX_ITEMS = 300;

const DEFAULT_ITEMS = 100;

/** A token is opaque to us; only its shape is ours to check. */
const TOKEN = /^[A-Za-z0-9_-]{1,64}$/;

function profilesFrom(raw: unknown): string[] | undefined {
  if (typeof raw !== "string" || raw.trim() === "") return undefined;
  const named = raw
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name !== "");
  return named.length > 0 ? named : undefined;
}

function limitFrom(raw: unknown): number {
  const asked = Number(raw);
  if (!Number.isFinite(asked) || asked < 1) return DEFAULT_ITEMS;
  return Math.min(Math.floor(asked), MAX_ITEMS);
}

export function registerFeedRoutes(
  app: {
    get: (
      path: string,
      handler: (request: FastifyRequest, reply: FastifyReply) => unknown,
    ) => unknown;
  },
  deps: FeedDeps,
): void {
  /**
   * The merged stream.
   *
   * `profiles` filters it — the owner's per-source row — and an unknown
   * name simply matches nothing, which is the honest answer to a filter for a
   * publisher that is not configured. **An empty result is a fact about the
   * question**, not an error.
   */
  app.get("/api/feed", async (request: FastifyRequest, reply: FastifyReply) => {
    const query = (request.query ?? {}) as Record<string, unknown>;
    const items = deps.stream({
      profiles: profilesFrom(query.profiles),
      limit: limitFrom(query.limit),
    });
    return reply.send({ items });
  });

  /**
   * The picture.
   *
   * **The headers arrive with the image rather than being added here.** A
   * content type is a claim the origin makes — HTML labelled `image/png`
   * passes an allow-list — so what protects this is that nothing served from
   * it can execute as us, whatever it turns out to be. `imageForToken` returns
   * `sandbox; default-src 'none'`, `nosniff` and `no-referrer` with the bytes,
   * character for character M27's asset route, so a handler cannot ship
   * without them.
   *
   * **Absent is 404 and never 502.** Every Washington Post item has no
   * picture, four of the NYT's eighteen have none, and a publisher's CDN may
   * simply refuse — none of that is the daemon failing, and a page that has to
   * distinguish "no picture" from "something went wrong" will get it wrong.
   */
  /**
   * What the poller has been doing: one line per configured feed.
   *
   * Its own route rather than a section of the status document, because that
   * document is assembled in the registry and rendered by the dashboard — two
   * shared surfaces for a question that stands on its own. **A feed that has
   * never been polled is a row here, not an absence**: "no rows" would read as
   * "no feeds configured" when it means "none polled yet".
   */
  app.get("/api/feed/status", async (_request: FastifyRequest, reply: FastifyReply) => {
    if (deps.status === undefined) return reply.code(404).send();
    return reply.send(deps.status());
  });

  app.get("/api/feed/image/:token", async (request: FastifyRequest, reply: FastifyReply) => {
    const { token } = request.params as { token: string };
    // Checked before it reaches the store: a token is ours, and one that could
    // not have been issued is refused without a query.
    if (!TOKEN.test(token)) return reply.code(404).send();

    const image = await deps.image(token);
    if (image === null) return reply.code(404).send();
    return reply.headers({ ...image.headers }).send(Buffer.from(image.bytes));
  });
}
