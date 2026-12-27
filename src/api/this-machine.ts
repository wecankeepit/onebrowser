/**
 * `GET /api/this-machine` (card TH1, 24 December 2026): what this machine lacks, as rows (`src/this-machine/look.ts`): the thing in plain words, who does it, its state (`ok`, `missing`,
 * `unknown`, `not_needed`), what fails without it, since when, and when it was last looked at. The owner's own route: behind the token or the owner's own login like every route, and not among the
 * readers' routes, so a reader's request is refused before it gets here. Read only: it asks nothing of a site, a peer, the key store or the bridge, starts no turn, writes nothing and raises
 * nothing; no row carries a value, an address, a login, a port or a path.
 */
import type { FastifyReply, FastifyRequest } from "fastify";
import type { ThisMachine } from "../this-machine/look.ts";

export function registerThisMachineRoute(
  app: { get: (path: string, handler: (request: FastifyRequest, reply: FastifyReply) => unknown) => unknown },
  deps: { look: () => ThisMachine | Promise<ThisMachine> },
): void {
  app.get("/api/this-machine", async (_request, reply) => reply.code(200).header("cache-control", "no-store").send(await deps.look()));
}
