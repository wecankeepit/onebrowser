/**
 * The lease routes, M33 piece 2: the daemon's side of the owner's task
 * layer. Behind the API token like every other `/api` route; the MCP server in
 * src/mcp/ is their only intended caller, inside the owner's own Claude Code
 * session. See src/tasks/leases.ts for what a lease holds, and
 * docs/m33-task-layer.md.
 *
 *   POST   /api/tasks/leases                       { profile, url? }  -> 201 { lease }
 *   GET    /api/tasks/leases                                          -> { leases }
 *   POST   /api/tasks/leases/:lease/:action        { ...args }        -> the action's result
 *   DELETE /api/tasks/leases/:lease                                   -> { released }
 *
 * An action's result is 200 whether it was done, refused or failed: the body
 * says which (`ok`, `outcome`, `detail`), with the page's URL and title after
 * it. 404 is only for a lease that no longer exists.
 */
import type { FastifyReply, FastifyRequest } from "fastify";
import type { TaskLeases } from "../tasks/leases.ts";

/** The tools a lease answers, in the order the MCP server lists them. */
export const LEASE_ACTIONS = ["screenshot", "read_page", "find", "click", "type", "key", "scroll", "navigate", "upload", "wait"] as const;

/** How often idle leases are looked for; the limit itself is LEASE_IDLE_MS. */
const SWEEP_MS = 30_000;

type Handler = (request: FastifyRequest, reply: FastifyReply) => unknown;

/** The part of the Fastify instance these routes use, as front-page.ts takes it. */
interface TaskApp {
  get: (path: string, handler: Handler) => unknown;
  post: (path: string, handler: Handler) => unknown;
  delete: (path: string, handler: Handler) => unknown;
  addHook: (name: "onClose", hook: () => Promise<void>) => unknown;
}

export function registerTaskRoutes(app: TaskApp, leases: TaskLeases): void {
  app.post("/api/tasks/leases", async (request, reply) => {
    const body = (request.body ?? {}) as { profile?: unknown; url?: unknown };
    if (typeof body.profile !== "string" || !body.profile) {
      return reply.code(400).send({ error: "bad_request", detail: "a lease names a profile" });
    }
    const result = await leases.lease(body.profile, typeof body.url === "string" && body.url ? body.url : undefined);
    if (!result.ok) return reply.code(result.status).send({ error: result.error, detail: result.detail });
    return reply.code(201).send({ lease: result.lease });
  });

  app.get("/api/tasks/leases", async () => ({ leases: leases.list() }));

  app.post("/api/tasks/leases/:lease/:action", async (request, reply) => {
    const { lease, action } = request.params as { lease: string; action: string };
    if (!(LEASE_ACTIONS as readonly string[]).includes(action)) {
      return reply.code(404).send({ error: "no_such_action", detail: `a lease answers ${LEASE_ACTIONS.join(", ")}` });
    }
    if (!leases.list().some((l) => l.leaseId === lease)) {
      return reply.code(404).send({ error: "no_such_lease", detail: `there is no lease ${lease}; it was finished or left idle` });
    }
    const args = (request.body && typeof request.body === "object" ? request.body : {}) as Record<string, unknown>;
    return reply.send(await leases.act(lease, action, args));
  });

  app.delete("/api/tasks/leases/:lease", async (request, reply) => {
    const { lease } = request.params as { lease: string };
    const released = await leases.release(lease, "finished by you");
    if (!released) return reply.code(404).send({ error: "no_such_lease", detail: `there is no lease ${lease}` });
    return reply.send({ released: true });
  });

  const sweeper = setInterval(() => void leases.sweep().catch(() => undefined), SWEEP_MS);
  sweeper.unref?.();
  app.addHook("onClose", async () => {
    clearInterval(sweeper);
    await leases.stop();
  });
}
