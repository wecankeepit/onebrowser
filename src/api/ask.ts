/**
 * `/api/ask` (card NU1; docs/api.md): the question box of the machine's own owner. GET says who would answer and, where nobody would, the one next step; POST takes a question.
 * It spends the owner's own allowance, so it answers the owner in person only (a request made on this machine, or their own tailnet login), never a client.
 */
import type { FastifyReply, FastifyRequest } from "fastify";
import { ASK_MAX, type AskService } from "../ask/index.ts";
import { refusal, type PressHere } from "./press.ts";

export function questionFrom(body: unknown): { question: string } | string {
  if (!body || typeof body !== "object" || Array.isArray(body)) return "the body must be a JSON object";
  const extra = Object.keys(body).find((key) => key !== "question");
  if (extra !== undefined) return "the body has only \"question\"";
  const question = (body as { question?: unknown }).question;
  if (typeof question !== "string" || !question.trim()) return '"question" must be a non-empty string';
  if (question.length > ASK_MAX) return `"question" must be at most ${ASK_MAX} characters`;
  return { question: question.trim() };
}

type Handler = (request: FastifyRequest, reply: FastifyReply) => unknown;

export function registerAskRoutes(app: { get: (path: string, handler: Handler) => unknown; post: (path: string, handler: Handler) => unknown }, ask: Pick<AskService, "status" | "ask" | "fresh"> & Partial<Pick<AskService, "setUp">>, operatorHere: (request: FastifyRequest) => Promise<boolean>, press?: PressHere): void {
  const refused = (reply: FastifyReply) => reply.code(403).send({ error: "forbidden", message: "this answers the owner of this machine only" });
  app.get("/api/ask", async (request, reply) => {
    if (!(await operatorHere(request))) return refused(reply);
    await ask.fresh();
    return reply.header("cache-control", "no-store").send(ask.status());
  });
  app.post("/api/ask", async (request, reply) => {
    if (!(await operatorHere(request))) return refused(reply);
    // A form on another site can't send this type without asking first, so a page elsewhere can't put a question here.
    if (!/^application\/json\s*(;|$)/i.test(request.headers["content-type"] ?? "")) return reply.code(415).send({ error: "unsupported_media_type", message: "the body must be JSON" });
    const asked = questionFrom(request.body);
    if (typeof asked === "string") return reply.code(400).send({ error: "bad_request", message: asked });
    let gone = false;
    reply.raw.on("close", () => { gone = !reply.raw.writableFinished; });
    const outcome = await ask.ask(asked.question, { cancelled: () => gone });
    return reply.code(outcome.ok ? 200 : outcome.failure === "nobody_ready" ? 503 : 502).header("cache-control", "no-store").send(outcome);
  });
  // The button of the step the page shows (src/ask/set-up.ts). It names a step, never a command, and only the one that is next is taken.
  if (!press || !ask.setUp) return;
  app.post("/api/ask/set-up", async (request, reply) => {
    if (!(await operatorHere(request))) return refused(reply);
    if (!/^application\/json\s*(;|$)/i.test(request.headers["content-type"] ?? "")) return reply.code(415).send({ error: "unsupported_media_type", message: "the body must be JSON" });
    const pressed = await press(request, null);
    if (!pressed.ok) return reply.code(403).send(refusal(pressed.why));
    const { program, kind } = (request.body ?? {}) as { program?: unknown; kind?: unknown };
    if (typeof program !== "string" || (kind !== "install" && kind !== "sign_in")) return reply.code(400).send({ error: "bad_request", message: 'the body is { "program", "kind": "install" or "sign_in" }' });
    await ask.fresh();
    if (!ask.setUp!(program, kind)) return reply.code(409).send({ error: "changed", message: "That isn't the next step any more. Look at the page again." });
    return reply.code(202).header("cache-control", "no-store").send(ask.status());
  });
}
