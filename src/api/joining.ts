/**
 * Adding a computer (docs/joining-ceremony.md; docs/api.md).
 *
 * **Between computers**, `/api/join/…`: only through `tailscale serve`, with the owner's own login, from another of their devices, and with no page behind it. The token
 * opens none of them, and that login is never enough: what counts is sealed or proven inside.
 *
 * **For the page**, `/api/joining…`: what gives something away, or can raise what is used, takes the owner's own press (press.ts).
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { JoinError, type Joining, type No } from "../joining/joining.ts";
import type { Device } from "../tailscale/devices.ts";
import { refusal, untilGone, type PressHere, type Question } from "./press.ts";

const SMALL = 8 * 1024;
const VISIT = 64 * 1024;
/** More keys than this are counted in the window, not named. */
const SAID_MAX = 6;

export const JOIN_NO: Record<No, [number, string]> = {
  settings: [409, "this computer's settings divide the turns by a list of their own (the line `computers`), and that goes first"],
  keys: [503, "this computer's key store doesn't open, so it can't be connected to another; unlock it, then try again"],
  tailscale: [409, "connecting two computers needs Tailscale on both; it isn't on here, or doesn't say this computer's name"],
  elsewhere: [409, "a computer is added on the one that keeps the list of your computers, and this isn't it"],
  not_now: [409, "another code is still open here; finish that first, or cancel it"],
  full: [409, "ten computers are the most there can be"],
  old: [409, "this computer's list of your computers is an older one; look it through first"],
  wrong_code: [404, "No computer is waiting with this code. Compare it with the other screen; it may also be older than ten minutes."],
  pause: [429, "That was wrong three times. You can try again in five minutes."],
  over: [410, "this code is no longer good; take a new one on the other computer"],
  others: [409, "this computer keeps the list of your computers; take the others away first"],
  not_saved: [507, "that couldn't be written to this computer's disk, so nothing has changed; look whether the disk is full, then press again"],
  none_found: [409, "no other computer of yours with onebrowser was found; look again first"],
  unknown: [404, "that computer isn't in the list any more"],
  not_yet: [409, "this version doesn't look for your other computers yet"],
  unreadable: [500, "the file that says which computers belong together can't be read, so nothing is changed"],
};

export interface JoinRoutes {
  joining: Joining;
  /** The owner's own device behind a request from Tailscale Serve, by one forwarded address and their login; null for anything else. */
  from: (request: FastifyRequest) => Promise<Device | null>;
  press: PressHere;
  /** What was sent from here to a joined computer, by its key id. */
  sent?: (id: string) => string[];
  /** The turns, added to what the page is told. */
  turns: () => unknown;
}

const bodyOf = (request: FastifyRequest): Record<string, unknown> => (typeof request.body === "object" && request.body !== null && !Array.isArray(request.body) ? (request.body as Record<string, unknown>) : {});

export function registerJoiningRoutes(app: FastifyInstance, { joining, from, press, sent, turns }: JoinRoutes): void {
  app.register(async (scope) => {
    // JSON and nothing else, so no form of another site's can be read as one of these.
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser("application/json", { parseAs: "string", bodyLimit: VISIT }, (_request, body, done) => {
      try {
        done(null, body === "" ? {} : JSON.parse(body as string));
      } catch {
        done(Object.assign(new Error("bad"), { statusCode: 400 }), undefined);
      }
    });
    scope.setErrorHandler((error: Error & { statusCode?: number }, request, reply) => {
      const answer = (status: number, code: string, message: string) => reply.code(status).header("cache-control", "no-store").send({ error: code, message });
      if (error instanceof JoinError) return answer(...([JOIN_NO[error.why][0], error.why, JOIN_NO[error.why][1]] as const));
      const status = error.statusCode && error.statusCode >= 400 && error.statusCode < 500 ? error.statusCode : 500;
      request.log.warn({ route: "joining", status }, "joining request refused");
      return answer(status, status === 500 ? "failed" : "bad_request", status === 500 ? "the request could not be completed" : "the request could not be read");
    });

    /* ---------------------------------------------------------- between computers */

    type Peer = (device: string, body: Record<string, unknown>) => unknown;
    const peer = (method: "GET" | "POST", path: string, bodyLimit: number, answer: Peer): void => {
      scope.route({
        method,
        url: `/api/join/${path}`,
        bodyLimit,
        handler: async (request, reply) => {
          reply.header("cache-control", "no-store");
          const device = request.headers.origin === undefined && request.headers["sec-fetch-site"] === undefined ? await from(request) : null;
          // One sentence for all, so that it tells nobody more than that.
          const said = device && (await answer(device.id, bodyOf(request)));
          return said ? reply.send(said) : reply.code(403).send({ error: "forbidden", message: "this answers the owner's own computers, through Tailscale" });
        },
      });
    };
    peer("GET", "hello", SMALL, () => joining.hello());
    peer("POST", "note", SMALL, (device, body) => joining.note(device, body));
    peer("POST", "fetch", SMALL, (device, body) => joining.fetch(device, body));
    peer("POST", "back", SMALL, (device, body) => joining.back(device, body));
    peer("POST", "open", SMALL, (device, body) => joining.open(device, body));
    peer("POST", "say", SMALL, async (device, body) => {
      await joining.ready().catch(() => undefined);
      return joining.say(device, body);
    });
    peer("POST", "knock", SMALL, (device) => joining.knock(device));
    peer("POST", "visit", VISIT, (device, body) => joining.visit(device, body));

    /* ---------------------------------------------------------- the page */

    // A boolean, and the 403 sent here: a FastifyReply is thenable, so a helper must not return one.
    const refused = async (request: FastifyRequest, reply: FastifyReply, question: Question | null): Promise<boolean> => {
      const pressed = await press(request, question, untilGone(reply.raw));
      if (pressed.ok) return false;
      void reply.code(403).header("cache-control", "no-store").send(refusal(pressed.why));
      return true;
    };
    const view = (reply: FastifyReply) => reply.header("cache-control", "no-store").send({ ...joining.view(), turns: turns() });
    const nameOf = (id: unknown): string => {
      const name = typeof id === "string" ? joining.nameOf(id) : null;
      if (name === null) throw new JoinError("unknown");
      return name;
    };

    scope.get("/api/joining", async (_request, reply) => view(reply));
    scope.post("/api/joining/look", async (request, reply) => {
      if (await refused(request, reply, null)) return reply;
      return reply.header("cache-control", "no-store").send(await joining.look());
    });
    scope.post("/api/joining/code", async (request, reply) => {
      if (await refused(request, reply, null)) return reply;
      await joining.newCode();
      return view(reply);
    });
    scope.post("/api/joining/stop", async (_request, reply) => {
      await joining.stopShowing();
      return view(reply);
    });
    scope.post("/api/joining/words", async (request, reply) => {
      const { yes } = bodyOf(request);
      if (typeof yes !== "boolean") return reply.code(400).send({ error: "bad_request", message: 'the body must be {"yes": true} or {"yes": false}' });
      if (yes && (await refused(request, reply, null))) return reply;
      await joining.answerWords(yes);
      return view(reply);
    });
    scope.post("/api/joining/add", async (request, reply) => {
      // Asked before the code is tried as well, so that nobody else uses up the three tries.
      if (await refused(request, reply, null)) return reply;
      const { slot, name } = await joining.find(bodyOf(request)["code"]);
      const question: Question = {
        what: "letting another computer in",
        text: `Let a new computer in?\n\nIt calls itself "${name}". Is it in front of you, and did you read the code off its own screen? If somebody else gave you the code, press Cancel.\n\nIt will share your programs' turns. It gets no keys, no sign-ins and none of your settings.`,
        yes: "Let it in",
      };
      if (await refused(request, reply, question)) {
        joining.cancel();
        return reply;
      }
      await joining.ready();
      joining.agree(slot);
      return view(reply);
    });
    scope.post("/api/joining/cancel", async (_request, reply) => {
      joining.cancel();
      return view(reply);
    });
    scope.post("/api/joining/seen", async (_request, reply) => {
      joining.seen();
      return view(reply);
    });
    scope.post("/api/joining/away", async (request, reply) => {
      const { id } = bodyOf(request);
      const name = nameOf(id);
      const names = sent?.(joining.keyOf(id as string) ?? "") ?? [];
      const some = names.length > SAID_MAX ? `${names.slice(0, SAID_MAX).join(", ")} and ${names.length - SAID_MAX} more` : names.join(", ");
      const text = `Take ${name} away?\n\nIt gives its turns back and starts no more once it hears of it. Keys that were sent to it stay there${some ? ` (from here: ${some})` : ""}, and so do the sign-ins of the programs on it. If it is lost or not yours any more, replace the keys at their providers and sign that computer out on the pages of your programs' accounts.`;
      if (await refused(request, reply, { what: "taking a computer away", text, yes: "Take it away" })) return reply;
      joining.takeAway(id as string);
      return view(reply);
    });
    scope.post("/api/joining/alone", async (request, reply) => {
      const text = "Leave your other computers?\n\nThis one then counts its turns alone, so together you may run more than your plan has. Keys you got stay here.";
      if (await refused(request, reply, { what: "leaving the other computers", text, yes: "Leave" })) return reply;
      joining.alone();
      return view(reply);
    });
    scope.post("/api/joining/right", async (request, reply) => {
      if (await refused(request, reply, { what: "an older list of computers", text: "Do all the computers on the page belong to you?\n\nThe list is older than what one of them has seen. Take away the ones that don't belong, then press this.", yes: "That's right" })) return reply;
      joining.lookedThrough();
      return view(reply);
    });
    scope.post("/api/joining/press-again", async (request, reply) => {
      const { id } = bodyOf(request);
      const device = joining.formerly().find((one) => one.id === id);
      if (!device) throw new JoinError("unknown");
      if (await refused(request, reply, { what: "a device that may press again", text: `May ${device.name} press here again?\n\nIt was one of the computers that worked together with this one. Allow it only if you use it yourself.`, yes: "Allow it" })) return reply;
      joining.mayPressAgain(device.id);
      return view(reply);
    });
  });
}
