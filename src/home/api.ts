/**
 * `/api/home` (card NU5; docs/api.md): what the box for the shared page's code on this computer's own page calls. The owner of this machine in
 * person only, as `/api/ask`: joining hands an account the use of this computer. So what is changed here takes a press of the owner's (api/press.ts), and the
 * yes a window on this computer's screen, where one can be shown.
 */
import type { FastifyReply, FastifyRequest } from "fastify";
import { refusal, untilGone, type PressHere, type Question } from "../api/press.ts";
import { NAME_MAX, type HomeService } from "./service.ts";

type Handler = (request: FastifyRequest, reply: FastifyReply) => unknown;

export function registerHomeRoutes(app: { get: (path: string, handler: Handler) => unknown; post: (path: string, handler: Handler) => unknown }, home: Pick<HomeService, "status" | "enter" | "answer" | "leave" | "removeBrowser">, operatorHere: (request: FastifyRequest) => Promise<boolean>, press?: PressHere): void {
  const guard = async (request: FastifyRequest, reply: FastifyReply): Promise<boolean> => {
    if (!(await operatorHere(request))) {
      reply.code(403).send({ error: "forbidden", message: "this answers the owner of this machine only" });
      return false;
    }
    // A form on another site can't send this type without asking first.
    if (request.method === "POST" && !/^application\/json\s*(;|$)/i.test(request.headers["content-type"] ?? "")) {
      reply.code(415).send({ error: "unsupported_media_type", message: "the body must be JSON" });
      return false;
    }
    reply.header("cache-control", "no-store");
    return true;
  };
  /** Whether this press counts; the 403 is sent here where it doesn't. */
  const pressed = async (request: FastifyRequest, reply: FastifyReply, question: Question | null = null): Promise<boolean> => {
    if (!press) return true;
    const got = await press(request, question, untilGone(reply.raw));
    if (!got.ok) reply.code(403).send(refusal(got.why));
    return got.ok;
  };
  const CHANGED = { error: "changed", message: "somebody else asked meanwhile, so nothing was joined; look at the page again" };
  const field = (body: unknown, name: string): unknown => (body && typeof body === "object" ? (body as Record<string, unknown>)[name] : undefined);

  app.get("/api/home", async (request, reply) => ((await guard(request, reply)) ? reply.send(home.status()) : reply));
  app.post("/api/home/code", async (request, reply) => {
    if (!(await guard(request, reply))) return reply;
    const code = field(request.body, "code");
    if (typeof code !== "string" || code.length > 40) return reply.code(400).send({ error: "bad_request", message: '"code" must be the code shown on the page' });
    if (!(await pressed(request, reply))) return reply;
    return reply.send(await home.enter(code));
  });
  app.post("/api/home/answer", async (request, reply) => {
    if (!(await guard(request, reply))) return reply;
    const yes = field(request.body, "yes");
    const name = field(request.body, "name");
    if (typeof yes !== "boolean") return reply.code(400).send({ error: "bad_request", message: '"yes" must be true or false' });
    if (name !== undefined && (typeof name !== "string" || name.length > NAME_MAX)) return reply.code(400).send({ error: "bad_request", message: `"name" must be at most ${NAME_MAX} characters` });
    const now = home.status();
    // The yes is for the asking the page showed, by its own mark: another may have come with the same account and browser.
    if (yes && press && now.state === "confirm" && field(request.body, "asked") !== now.asked) return reply.code(409).send(CHANGED);
    const text = `Let ${now.account} use this computer from the shared page? It was asked by ${now.browser}.${now.again ? " This computer already answers that account." : ""}`;
    // A no needs no proof.
    if (yes && !(await pressed(request, reply, now.state === "confirm" ? { what: "the shared page's account", text, yes: "Allow", orWithout: true } : null))) return reply;
    if (yes && home.status().asked !== now.asked) return reply.code(409).send(CHANGED);
    return reply.send(await home.answer(yes, name));
  });
  app.post("/api/home/remove", async (request, reply) => {
    if (!(await guard(request, reply))) return reply;
    const browser = field(request.body, "browser");
    if (typeof browser !== "string" || browser.length > 40) return reply.code(400).send({ error: "bad_request", message: '"browser" must be one of the list' });
    if (!(await pressed(request, reply))) return reply;
    return reply.send(await home.removeBrowser(browser));
  });
  app.post("/api/home/leave", async (request, reply) => ((await guard(request, reply)) && (await pressed(request, reply)) ? reply.send(await home.leave()) : reply));
}
