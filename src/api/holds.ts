/**
 * `GET /api/holds` (card R1c, contract multi-node §11): what this node knows of each governed identity's hold. Read-only, behind the token like every
 * other API route, and nothing in it is a secret: no uid, no token, no counts (the hold document's own contents are in bloomwinnow's
 * Firestore; this says who holds it, until when, how often this node wrote it, which fields it has, and, since card H2, the stops this node knows
 * on it: key, end, reason and kind, never a wall's page). `{enabled: false}` when `holds.enabled` is off.
 */
import type { FastifyReply, FastifyRequest } from "fastify";
import type { Registry } from "../registry/index.ts";

export function registerHoldsRoute(
  app: { get: (path: string, handler: (request: FastifyRequest, reply: FastifyReply) => unknown) => unknown },
  deps: { registry: Registry },
): void {
  app.get("/api/holds", async (_request, reply) => {
    const holds = deps.registry.holds;
    return reply.code(200).header("cache-control", "no-store").send(holds ? holds.status() : { enabled: false });
  });
}
