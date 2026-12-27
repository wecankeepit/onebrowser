/** Adding a place from the page (docs/first-place.md): the owner's, at this computer. The token is asked of every /api/ route before this is. */
import type { FastifyReply, FastifyRequest } from "fastify";
import { PlaceRefused } from "../places/settings.ts";
import type { Places } from "../places/service.ts";
import { sentFromElsewhere } from "./own-page.ts";
import { fromThisComputer } from "./sign-in.ts";

type Handler = (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>;

/** The dashboard at either name of this computer: the Origin is the address the request was made to. A program sends none. */
const fromOurPage = (headers: { host?: string | undefined; origin?: string | string[] | undefined }): boolean =>
  /^(127\.0\.0\.1|localhost)(:\d{1,5})?$/.test(headers.host ?? "") && headers.origin === `http://${headers.host}`;

const STATUS: Record<string, number> = { bad_address: 400, google: 400, no_such_place: 404 };

export function registerPlacesRoutes(app: { get: (path: string, handler: Handler) => unknown; post: (path: string, handler: Handler) => unknown }, places: Pick<Places, "add" | "byWord" | "done" | "remove" | "signIn" | "view">): void {
  const only = (handler: Handler): Handler => async (request, reply) => {
    reply.header("cache-control", "no-store");
    if (!fromThisComputer(request)) return reply.code(403).send({ error: "forbidden", message: "this is set up on the computer itself" });
    try {
      return await handler(request, reply);
    } catch (error) {
      if (!(error instanceof PlaceRefused)) throw error;
      return reply.code(STATUS[error.code] ?? 409).send({ error: error.code, message: error.message });
    }
  };
  const id = (request: FastifyRequest): string => (request.params as { id: string }).id;
  // The other presses: another page's call is refused. A program with the key sends no Origin and goes on.
  const press = (handler: Handler): Handler => only(async (request, reply) => {
    if (sentFromElsewhere(request)) return reply.code(403).send({ error: "forbidden", message: "this is pressed on onebrowser's own page" });
    return handler(request, reply);
  });
  // These two close what waits for a sign-in, so beside the key and this computer they are asked by our own page: its Origin and its Host.
  const page = (handler: Handler): Handler => only(async (request, reply) => {
    if (!fromOurPage(request.headers)) return reply.code(403).send({ error: "forbidden", message: "this is pressed on onebrowser's own page" });
    return handler(request, reply);
  });
  app.post("/api/places/:id/done", page(async (request, reply) => {
    const done = await places.done(id(request));
    return reply.code(done.status).send(done.body);
  }));
  app.post("/api/places/:id/by-word", page(async (request, reply) => {
    await places.byWord(id(request));
    return reply.send({ by_your_word: true });
  }));
  app.get("/api/places", only(async (_request, reply) => reply.send(await places.view())));
  app.post("/api/places/:id/signin", press(async (request, reply) => {
    const opened = await places.signIn(id(request));
    return reply.send({ window: opened === true, ...(typeof opened === "string" ? { why: opened } : {}) });
  }));
  app.post("/api/places", press(async (request, reply) => reply.send(await places.add((request.body as { address?: unknown } | null)?.address))));
  app.post("/api/places/:id/remove", press(async (request, reply) => {
    await places.remove(id(request));
    return reply.send({ removed: true });
  }));
}
