/**
 * `POST /api/browse` (the manager's ruling, 30 October 2026): "retrieve URL(s) given a browser-use prompt" beside
 * "retrieve URL X". See src/browse/run.ts for what runs and src/browse/stream.ts for the rules it is held to.
 *
 *   {prompt, effort 1–5, schema?, hosts?, maxSteps?, timeoutMs?, driver?}
 *   → {driver: "claude", ok, failure, answer, pages: [{url, title, at}], actions: [{at, tool, target, ok}], steps, usage, model,
 *      terminalReason, permissionDenials, tabsLeftOpen, device, effort, ms}
 *
 * Claude does every such task, and the answer says so. A caller that must not have Claude used sends `driver: "code"`, as on a seat turn: no code of ours
 * does a task in free words, so it is refused (409 unavailable, kind code) before anything opens.
 *
 * 200 when it answered, 502 when it did not (the body says why), 503 when browse is not configured. Calls are queued,
 * one at a time. Each is logged whole, its prompt with it.
 */
import type { FastifyReply, FastifyRequest } from "fastify";
import type { BrowseRequest, BrowseRunner, Effort } from "../browse/run.ts";

export const BROWSE_PROMPT_MAX = 8_000;
export const BROWSE_STEPS = { default: 40, max: 200 } as const;
export const BROWSE_TIMEOUT_MS = { default: 300_000, min: 10_000, max: 900_000 } as const;
const HOST = /^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+$/i;

/** The request, or what is wrong with it. */
export function browseRequestFrom(body: unknown): BrowseRequest | string {
  if (!body || typeof body !== "object" || Array.isArray(body)) return "the body must be a JSON object";
  const b = body as Record<string, unknown>;
  if (typeof b["prompt"] !== "string" || !b["prompt"].trim()) return '"prompt" must be a non-empty string';
  if (b["prompt"].length > BROWSE_PROMPT_MAX) return `"prompt" must be at most ${BROWSE_PROMPT_MAX} characters`;
  if (!Number.isInteger(b["effort"]) || (b["effort"] as number) < 1 || (b["effort"] as number) > 5) return '"effort" must be 1, 2, 3, 4 or 5';
  if (b["schema"] !== undefined && (!b["schema"] || typeof b["schema"] !== "object" || Array.isArray(b["schema"]))) return '"schema" must be a JSON Schema object';
  if (b["hosts"] !== undefined && (!Array.isArray(b["hosts"]) || b["hosts"].length > 50 || !b["hosts"].every((h) => typeof h === "string" && HOST.test(h)))) {
    return '"hosts" must be up to 50 host names';
  }
  const steps = b["maxSteps"] ?? BROWSE_STEPS.default;
  if (!Number.isInteger(steps) || (steps as number) < 1 || (steps as number) > BROWSE_STEPS.max) return `"maxSteps" must be 1 to ${BROWSE_STEPS.max}`;
  const timeout = b["timeoutMs"] ?? BROWSE_TIMEOUT_MS.default;
  if (!Number.isInteger(timeout) || (timeout as number) < BROWSE_TIMEOUT_MS.min || (timeout as number) > BROWSE_TIMEOUT_MS.max) {
    return `"timeoutMs" must be ${BROWSE_TIMEOUT_MS.min} to ${BROWSE_TIMEOUT_MS.max}`;
  }
  return {
    prompt: b["prompt"].trim(),
    effort: b["effort"] as Effort,
    ...(b["schema"] ? { schema: b["schema"] as Record<string, unknown> } : {}),
    ...(Array.isArray(b["hosts"]) && b["hosts"].length ? { hosts: b["hosts"] as string[] } : {}),
    maxSteps: steps as number,
    timeoutMs: timeout as number,
  };
}

export function registerBrowseRoutes(
  app: { post: (path: string, handler: (request: FastifyRequest, reply: FastifyReply) => unknown) => unknown },
  runner: BrowseRunner,
): void {
  app.post("/api/browse", async (request: FastifyRequest, reply: FastifyReply) => {
    if (!/^application\/json\s*(;|$)/i.test(request.headers["content-type"] ?? "")) {
      return reply.code(415).send({ error: "unsupported_media_type", message: "the body must be JSON" });
    }
    const driver = (request.body as { driver?: unknown } | null)?.driver;
    if (driver !== undefined && driver !== "code" && driver !== "claude") return reply.code(400).send({ error: "bad_request", message: '"driver" must be "code" or "claude"' });
    const asked = browseRequestFrom(request.body);
    if (typeof asked === "string") return reply.code(400).send({ error: "bad_request", message: asked });
    if (driver === "code") return reply.code(409).send({ error: "unavailable", kind: "code", message: "a task in free words needs Claude, and the request allows code alone; nothing was opened" });
    const running = runner.run(asked);
    if (!running) return reply.code(503).send({ error: "not_configured", message: "browse is not configured (no browse block in the config)" });
    const outcome = await running;
    // The "browse call" line is the runner's own, written for every call, the recipe's included, with secrets masked.
    return reply.code(outcome.ok ? 200 : 502).send({ driver: "claude", ...outcome });
  });
}
