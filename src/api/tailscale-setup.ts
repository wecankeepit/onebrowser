/**
 * Card TS1: the routes the computer's own page uses to set Tailscale up (docs/api.md, "Ask from your phone, over Tailscale").
 *
 * **This computer only.** A request that came through Tailscale is refused whoever sent it, so a phone can't change how it is reached. The hook has
 * already asked for the token.
 */
import type { FastifyReply, FastifyRequest } from "fastify";
import type { TailscaleSetup } from "../tailscale/setup.ts";
import { fromThisComputer } from "./sign-in.ts";

type Handler = (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>;

export function registerTailscaleRoutes(app: { get: (path: string, handler: Handler) => unknown; post: (path: string, handler: Handler) => unknown }, setup: Pick<TailscaleSetup, "look" | "switchOn" | "switchOff">): void {
  const only = (handler: Handler): Handler => async (request, reply) => {
    reply.header("cache-control", "no-store");
    if (!fromThisComputer(request)) return reply.code(403).send({ error: "forbidden", message: "this is set up on the computer itself" });
    return handler(request, reply);
  };
  app.get("/api/tailscale", only(async (_request, reply) => reply.send(await setup.look())));
  app.post("/api/tailscale/on", only(async (request, reply) => {
    const body = (request.body ?? {}) as { host?: unknown; account?: unknown };
    if (typeof body.host !== "string" || typeof body.account !== "string") return reply.code(400).send({ error: "bad_request", message: 'the body must be {"host": "...", "account": "..."} as the page showed them' });
    const done = await setup.switchOn({ host: body.host, account: body.account });
    return reply.code(done.ok ? 200 : 409).send(done);
  }));
  app.post("/api/tailscale/off", only(async (_request, reply) => {
    const done = await setup.switchOff();
    return reply.code(done.ok ? 200 : 409).send(done);
  }));
}
