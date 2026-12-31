/**
 * "My computers" (docs/another-computer.md; docs/api.md): the list in the settings, how each program's turns are divided by it, and what a share waits for.
 *
 *   GET  /api/computers         -> { self, on, list, place, read, fits, there, removed, programs } or { self, on: false }: the settings' own names, counts, and nothing of a turn
 *   POST /api/computers/alone   the owner's own press: this computer counts alone from now on
 *
 * The press needs the window or the owner's own login, also where no window can be shown (docs/press-here.md): it can raise what a computer uses. A computer is taken out
 * of the division by "Remove" on the shared page, so there is no press for that here.
 */
import type { FastifyReply, FastifyRequest } from "fastify";
import { refusal, untilGone, type PressHere, type Question } from "./press.ts";
import type { TurnShares } from "../computers/turns.ts";

type Handler = (request: FastifyRequest, reply: FastifyReply) => unknown;
export type ComputersTurns = Pick<TurnShares, "now" | "alone">;

const NOT_ALONE = {
  in_a_list: { code: 409, message: "this computer is in a list of computers: take the line `computers` out of its settings first" },
  not_saved: { code: 507, message: "that couldn't be written to this computer's disk, so nothing has changed; look whether the disk is full, then press again" },
} as const;

/** The turns for the page, by the names a person gave: `nameOf` for a list whose own names aren't any. */
export function turnsBody(turns: Pick<ComputersTurns, "now">, self: string, nameOf: (id: string) => string | null = (id) => id) {
  const now = turns.now();
  const own = nameOf(self) ?? self;
  if (!now) return { self: own, on: false as const };
  const list = now.list.map((id) => nameOf(id) ?? "Another computer");
  const named = (no: number | null) => (no === null ? null : (list[no] ?? null));
  return {
    self: own,
    on: true as const,
    list,
    place: now.place,
    read: now.read,
    fits: now.fits,
    there: list.filter((_, no) => now.there.includes(no)),
    removed: now.removed,
    programs: now.shares.map(({ surface, waitsFor, ...share }) => ({ program: surface, ...share, waitsFor: named(waitsFor) })),
  };
}

export function registerComputersRoutes(app: { get: (path: string, handler: Handler) => unknown; post: (path: string, handler: Handler) => unknown }, deps: { self: () => string; turns: ComputersTurns; press: PressHere }): void {
  app.get("/api/computers", (_request, reply) => reply.header("cache-control", "no-store").send(turnsBody(deps.turns, deps.self())));

  app.post("/api/computers/alone", async (request, reply) => {
    // A form on another site can't send this type without asking first.
    if (!/^application\/json\s*(;|$)/i.test(request.headers["content-type"] ?? "")) return reply.code(415).send({ error: "unsupported_media_type", message: "the body must be JSON" });
    const question: Question = { what: "this computer counts alone", text: "Let this computer run as many turns as it would alone? If another computer uses the same accounts, both then count against them.", yes: "Count alone" };
    const press = await deps.press(request, async () => question, untilGone(reply.raw));
    reply.header("cache-control", "no-store");
    if (!press.ok) return reply.code(403).send(refusal(press.why));
    const said = deps.turns.alone();
    return said === "alone" ? reply.send({ alone: true }) : reply.code(NOT_ALONE[said].code).send({ error: said, message: NOT_ALONE[said].message });
  });
}
