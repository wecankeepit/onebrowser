/**
 * Card N2 (contract proposals/multi-node.md §9): what a program-only node (`role: programs`) answers, deny by default.
 *
 * The app is the same `buildApp`; with the role on, one `onRequest` hook, registered before every other, answers 404 to any request not on
 * this list, so a route added later to the daemon is closed on a program-only node until someone lists it here. Every route listed is still
 * behind the daemon's own token guard and its own bind, as on the mini: this hook only narrows. There is no program route to list: a hand
 * test of a program turn is `scripts/program-turn.mjs`, which builds its own service and touches no daemon.
 */
import type { FastifyReply, FastifyRequest } from "fastify";
import { pathOf } from "./address.ts";

export const PROGRAM_ONLY_ROUTES: ReadonlySet<string> = new Set([
  "GET /api/health",
  "GET /api/events",
  "GET /api/restart-safety",
  "GET /api/whoami",
  "GET /api/seats/bridge",
  "POST /api/seats/bridge/pair",
  "POST /api/seats/bridge/confirm",
]);

export function denyUnlessProgramOnly(app: { addHook: (name: "onRequest", hook: (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>) => unknown }): void {
  app.addHook("onRequest", async (request, reply) => {
    const path = pathOf(request.url);
    if (PROGRAM_ONLY_ROUTES.has(`${request.method} ${path}`)) return;
    return reply.code(404).send({ error: "not_found", message: "this node runs programs only; that route is not served here" });
  });
}
