/**
 * `GET /api/nodes` (card OL1, 23 December 2026): the other machines as the owner's pages show them, for the line at the foot of the dashboard and
 * the front page: each node named in `holds.peers`, whether its heartbeat is under 90 s old, since when it is silent, and where it says its own
 * pages are. Behind the token or the owner's own login like every route, and **not** among the readers' routes, so a reader's request is refused before
 * it gets here and the address reaches only the owner. `{self, nodes: []}` where there is no heartbeat reader (no bridge) or no peer.
 */
import type { FastifyReply, FastifyRequest } from "fastify";
import type { PeerNodes } from "../holds/peer-nodes.ts";

export function registerNodesRoute(
  app: { get: (path: string, handler: (request: FastifyRequest, reply: FastifyReply) => unknown) => unknown },
  deps: { peers: PeerNodes; self: () => string },
): void {
  app.get("/api/nodes", async (_request, reply) => {
    const nodes = await deps.peers.list();
    return reply
      .code(200)
      .header("cache-control", "no-store")
      .send({
        self: deps.self(),
        nodes: nodes.map((peer) => ({ node: peer.node, alive: peer.alive, since: peer.lastSeen, url: peer.url })),
      });
  });
}
