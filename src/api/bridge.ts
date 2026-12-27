/**
 * The bloomwinnow bridge's routes (card t1, commit 2): `GET /api/seats/bridge`, its state (never its uid, its token or
 * a code), `POST /api/seats/bridge/connect` and `…/disconnect`, which write the service into the settings and take it out, and `POST /api/seats/bridge/pair`, a one-time code for the owner's page, answered there alone. 503
 * not_configured without `seats.bridge`; a failure of bloomwinnow's services is 502 with the service and its status.
 */
import type { FastifyReply, FastifyRequest } from "fastify";
import { refusal, untilGone, type PressHere } from "./press.ts";
import { BridgeError, PairRefused } from "../seats/bridge/auth.ts";
import type { SeatsBridgeConfig } from "../config/schema.ts";
import type { ServiceConfig } from "../seats/bridge/connect.ts";
import { NoSuchClaim, type Bridge } from "../seats/bridge/index.ts";

export type OperatorHere = (request: FastifyRequest) => Promise<boolean>;

export const NOT_HERE = {
  error: "forbidden",
  message: "this answers only the owner's own tailnet login, or a request made on this Mac (not relayed): a token from elsewhere is not enough",
};

/**
 * Card lw-third-computer: the settings' `only_computer: true`, which every first settings file carries, a second computer's too. `counts`: it is in force here.
 * `another`: the person says there is another computer; the line is set to false, and this one leaves the work no hold shares to the one that was there first.
 */
export interface OnlyComputer {
  counts: () => boolean;
  another: () => Promise<void>;
}

/** What "Connect" and "Disconnect" do to the settings; `read` asks the service for its public configuration. */
export interface ServiceSettings {
  read: () => Promise<ServiceConfig>;
  write: (service: ServiceConfig) => Promise<void>;
  remove: () => Promise<void>;
  current: () => SeatsBridgeConfig | null;
}

export const SAY_FIRST = {
  error: "another_computer",
  message: 'say first whether onebrowser already runs on another computer with this account, so that two computers don\'t do the same work: {"another": true} or {"another": false}',
};

export function registerBridgeRoutes(
  app: {
    get: (path: string, handler: (request: FastifyRequest, reply: FastifyReply) => unknown) => unknown;
    post: (path: string, handler: (request: FastifyRequest, reply: FastifyReply) => unknown) => unknown;
  },
  bridge: Bridge,
  operatorHere: OperatorHere,
  only?: OnlyComputer,
  /** What the pairing code and the yes take besides (press.ts); absent on a node that runs programs only, which has no page to press on. */
  press?: PressHere,
  /** Absent on a node that runs programs only: its settings are written by hand. */
  service?: ServiceSettings,
): void {
  const notConfigured = { error: "not_configured", message: "the bridge is not configured (no seats.bridge in the config)" };

  app.get("/api/seats/bridge", async (request, reply) => {
    const status = bridge.status();
    if (!status.configured) return reply.code(503).send(notConfigured);
    // Card OS1: the claiming account's address is shown to the person at the computer alone.
    if (status.claim?.account === undefined || (await operatorHere(request))) return reply.code(200).header("cache-control", "no-store").send(status);
    const { account: _account, ...claim } = status.claim;
    return reply.code(200).send({ ...status, claim });
  });

  /**
   * "Connect" and "Disconnect". Both change the settings file, so both take the owner in person and JSON, as the yes below does. Connecting asks the service's page for its public
   * configuration and calls nothing else; the code is asked for after it, with `pair`.
   */
  const refuse = (reply: FastifyReply, code: number, body: object): false => {
    void reply.code(code).send(body);
    return false;
  };
  const inPerson = async (request: FastifyRequest, reply: FastifyReply): Promise<boolean> => {
    if (!(await operatorHere(request))) return refuse(reply, 403, NOT_HERE);
    if (!/^application\/json\s*(;|$)/i.test(request.headers["content-type"] ?? "")) return refuse(reply, 415, { error: "unsupported_media_type", message: "the body must be JSON" });
    const pressed = press ? await press(request, null) : null;
    if (pressed && !pressed.ok) return refuse(reply, 403, refusal(pressed.why));
    return true;
  };
  if (service) {
    app.post("/api/seats/bridge/connect", async (request, reply) => {
      if (!(await inPerson(request, reply))) return reply;
      if (service.current()) return reply.code(409).send({ error: "connected", message: "a paired service is set up on this computer already" });
      let found: ServiceConfig;
      try {
        found = await service.read();
      } catch (error) {
        return reply.code(502).send({ error: "bridge_failed", message: error instanceof BridgeError ? error.message : "its page could not be read" });
      }
      try {
        await service.write(found);
      } catch {
        // The reason can quote the settings file, so it isn't passed on.
        return reply.code(500).send({ error: "settings", message: "the settings file couldn't be changed, so nothing is connected" });
      }
      if (!service.current()) return reply.code(500).send({ error: "settings", message: "the settings were written but not taken; look at the message on this page" });
      return reply.code(200).header("cache-control", "no-store").send(bridge.status());
    });

    app.post("/api/seats/bridge/disconnect", async (request, reply) => {
      if (!(await inPerson(request, reply))) return reply;
      const before = service.current();
      if (!before) return reply.code(503).send(notConfigured);
      try {
        await service.remove();
      } catch {
        // Other settings may need the service (`holds`); then nothing is given up.
        return reply.code(500).send({ error: "settings", message: "the settings file couldn't be changed, so nothing was disconnected: another setting in it may need the paired service" });
      }
      if (service.current()) return reply.code(500).send({ error: "settings", message: "the settings were written but not taken; look at the message on this page" });
      return reply.code(200).header("cache-control", "no-store").send({ disconnected: true, told: await bridge.disconnect(before) });
    });
  }

  app.post("/api/seats/bridge/pair", async (request, reply) => {
    if (!(await operatorHere(request))) return reply.code(403).send(NOT_HERE);
    const pressed = press ? await press(request, null) : null;
    if (pressed && !pressed.ok) return reply.code(403).send(refusal(pressed.why));
    if (!bridge.status().configured) return reply.code(503).send(notConfigured);
    // Asked of the person because the pairing service doesn't say it: `bridgeHello` answers with the code and this computer's own name. Once the contract has it say
    // whether the account has another computer (a card of its own), this question goes. Only the one that joins has to know; the first goes on as it did.
    if (only?.counts() && bridge.status().state !== "paired") {
      const another = (request.body as { another?: unknown } | null | undefined)?.another;
      if (typeof another !== "boolean") return reply.code(409).header("cache-control", "no-store").send(SAY_FIRST);
      if (another) {
        try {
          await only.another();
        } catch {
          // The reason can quote the settings file, so it isn't passed on.
          return reply.code(500).send({ error: "settings", message: "the settings file couldn't be changed, so no code was made; set `only_computer: false` in it and press Pair again" });
        }
        if (only.counts()) return reply.code(500).send({ error: "settings", message: "the settings were written but not taken, so no code was made; look at the message on this page" });
      }
    }
    try {
      const { code, expiresAt } = await bridge.pair();
      // The code goes to this answer and nowhere else: no log line, no event, no store.
      return reply.code(200).header("cache-control", "no-store").send({ code, expiresAt });
    } catch (error) {
      if (error instanceof PairRefused) return reply.code(409).header("cache-control", "no-store").send({ error: "pair_refused", message: error.message });
      if (error instanceof BridgeError) return reply.code(502).send({ error: "bridge_failed", message: error.message });
      return reply.code(502).send({ error: "bridge_failed", message: bridge.status().state === "lost" ? "the bridge's identity was refused; pair again" : "the pairing could not start" });
    }
  });

  /**
   * Card OS1: the yes or no to an account that has used the pairing code. In person only, like the code, and as JSON, which a page on another
   * site cannot send without asking first: a tailnet login travels with any request the browser makes.
   */
  app.post("/api/seats/bridge/confirm", async (request, reply) => {
    if (!(await operatorHere(request))) return reply.code(403).send(NOT_HERE);
    if (!bridge.status().configured) return reply.code(503).send(notConfigured);
    if (!/^application\/json\s*(;|$)/i.test(request.headers["content-type"] ?? "")) return reply.code(415).send({ error: "unsupported_media_type", message: "the body must be JSON" });
    const body = request.body as { allow?: unknown; at?: unknown } | null;
    if (typeof body?.allow !== "boolean" || Object.keys(body).some((key) => key !== "allow" && key !== "at")) return reply.code(400).send({ error: "bad_request", message: 'the body is {"allow": true, "at": "…"} (the time of the claim shown) or {"allow": false}' });
    // The yes hands this computer's seats over, so it takes the person's own press (press.ts). A no needs no proof.
    if (press && body.allow) {
      const changed = { error: "changed", message: "the account that asked is not the one the page showed, so nothing was paired; look at the page again" };
      const { claim } = bridge.status();
      if (claim && body.at !== claim.at) return reply.code(409).send(changed);
      const who = claim?.account ? `The account ${claim.account}` : "An account that gave no name";
      const text = claim ? `Let the paired service use this computer's seats? ${who} used your pairing code at ${new Date(claim.at).toTimeString().slice(0, 5)}. Allow it only if that was you.` : "";
      const pressed = await press(request, claim ? { what: "the paired service's account", text, yes: "Allow", orWithout: true } : null, untilGone(reply.raw));
      if (!pressed.ok) return reply.code(403).header("cache-control", "no-store").send(refusal(pressed.why));
      if (bridge.status().claim?.at !== claim?.at) return reply.code(409).send(changed);
    }
    try {
      await bridge.confirm(body.allow);
    } catch (error) {
      if (error instanceof NoSuchClaim) return reply.code(409).send({ error: "no_claim", message: error.message });
      return reply.code(502).send({ error: "bridge_failed", message: error instanceof BridgeError ? error.message : "the answer could not be given" });
    }
    return reply.code(200).header("cache-control", "no-store").send(bridge.status());
  });
}
