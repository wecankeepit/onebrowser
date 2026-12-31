/**
 * "Accounts in Chrome" (contract proposals/chrome-accounts.md): which of the owner's computers is signed in to which AI site, and with the owner's own account.
 * Nothing here says an address or a name: a Chrome is "signed in", "signed in to a different account", or "signed out".
 */
import type { FastifyReply, FastifyRequest } from "fastify";
import { SEAT_SITES, type SeatSite } from "../seats/catalog.ts";
import type { AccountsWatch } from "../seats/accounts-watch.ts";
import { sentFromElsewhere } from "./own-page.ts";

export type AccountsPage = Pick<AccountsWatch, "view" | "askNow" | "choose">;
type Handler = (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>;

export function registerAccountsRoutes(
  app: { get: (path: string, handler: Handler) => unknown; post: (path: string, handler: Handler) => unknown },
  deps: { page: AccountsPage; nodes: () => Promise<readonly { node: string; alive: boolean | null }[]>; operatorHere: (request: FastifyRequest) => Promise<boolean> },
): void {
  const owners = (handler: Handler): Handler => async (request, reply) => {
    reply.header("cache-control", "no-store");
    if (!(await deps.operatorHere(request))) return reply.code(403).send({ error: "forbidden" });
    return handler(request, reply);
  };
  const press = (handler: Handler): Handler =>
    owners(async (request, reply) => (sentFromElsewhere(request) ? reply.code(403).send({ error: "forbidden", message: "this is pressed on onebrowser's own page" }) : handler(request, reply)));
  app.get("/api/accounts", owners(async (_request, reply) => reply.send(await deps.page.view(await deps.nodes()))));
  app.post("/api/accounts/look", press(async (_request, reply) => {
    if (deps.page.askNow()) return reply.send({ looking: true });
    return reply.code(409).send({ error: "no_chrome", message: "Chrome isn't open here, or onebrowser's extension there needs a reload." });
  }));
  app.post("/api/accounts/mine", press(async (request, reply) => {
    const { n, site } = (request.body ?? {}) as { n?: unknown; site?: unknown };
    if (!Number.isSafeInteger(n) || !(SEAT_SITES as readonly unknown[]).includes(site)) return reply.code(400).send({ error: "bad_request" });
    if (deps.page.choose(n as number, site as SeatSite)) return reply.send({ mine: true });
    return reply.code(409).send({ error: "not_read", message: "That account isn't signed in there any more." });
  }));
}
