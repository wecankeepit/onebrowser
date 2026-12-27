/**
 * A DNS responder that answers for a handful of names and refuses the rest.
 *
 * The point of split DNS: the owner's phone asks for `www.nytimes.com`, and
 * if that phone is in reading mode it is told the mini's tailnet address, so
 * the page arrives through the profile with its subscription. If it is in
 * direct mode it gets the real answer and browses normally. The switch is the
 * one in the via banner, as everywhere else.
 *
 * Three things this deliberately will not do.
 *
 * It will not answer for a name no profile claims. A resolver on a tailnet that
 * answered for anything would be a resolver for the whole tailnet, and this one
 * exists to redirect three domains.
 *
 * It will not answer for an address it does not recognise. An unknown source is
 * "not a device of ours", not "direct" — the difference matters, because the
 * second would quietly serve strangers.
 *
 * And it will not recurse for anyone. Forwarding happens only for a name this
 * responder is authoritative for, asked by a device in direct mode, which is
 * the narrow case of "you asked me because of split DNS and the answer is that
 * you did not need me".
 */
import { createSocket, type Socket } from "node:dgram";
import { createServer, type Server } from "node:net";
import { Resolver } from "node:dns/promises";
import type { Logger } from "pino";
import { answer, empty, readQuestion, refuse, RCODE_SERVFAIL, TYPE_A, TYPE_AAAA, CLASS_IN } from "./wire.ts";

/** Short, so flipping the banner's switch is felt in seconds rather than minutes. */
export const DEFAULT_TTL_S = 10;

export interface ResponderDeps {
  /** The domains any profile claims; a name must be one or under one. */
  domains(): readonly string[];
  /** The mode of the device at this address, or null if it is not one of ours. */
  modeFor(address: string): string | null;
  /** The mini's own address, in the family the question asked about. */
  selfAddress(type: number): string | null;
  logger: Logger;
  ttlSeconds?: number;
  /** Overridden in tests; the real one asks the system resolver. */
  resolveReal?(name: string, type: number): Promise<string[]>;
}

/** Is this name one of the listed domains, or under one? */
export function listed(name: string, domains: readonly string[]): boolean {
  const clean = name.toLowerCase().replace(/\.$/, "");
  return domains.some((domain) => clean === domain || clean.endsWith(`.${domain}`));
}

async function systemResolve(name: string, type: number): Promise<string[]> {
  const resolver = new Resolver();
  return type === TYPE_AAAA ? resolver.resolve6(name) : resolver.resolve4(name);
}

/**
 * Decide one query and produce the bytes to send back.
 *
 * Separated from the sockets so the whole decision is testable without binding
 * a port: what a responder does is easy to get wrong in ways that only show up
 * as a phone quietly failing to load a page.
 */
export async function respond(packet: Buffer, from: string, deps: ResponderDeps): Promise<Buffer | null> {
  const question = readQuestion(packet);
  // Not a query we understand. Say nothing rather than guess at a reply.
  if (!question) return null;

  if (question.qclass !== CLASS_IN) return refuse(packet, question);
  if (question.type !== TYPE_A && question.type !== TYPE_AAAA) {
    // The name may well be ours; this record type is not something we serve.
    return listed(question.name, deps.domains()) ? empty(packet, question) : refuse(packet, question);
  }
  if (!listed(question.name, deps.domains())) return refuse(packet, question);

  const mode = deps.modeFor(from);
  if (mode === null) {
    deps.logger.debug({ from, name: question.name }, "dns query from an address with no signed-in device");
    return refuse(packet, question);
  }

  if (mode === "via") {
    const self = deps.selfAddress(question.type);
    // No address of that family — the mini has no IPv6 on the tailnet, say —
    // so there is no answer of that type rather than a wrong one.
    if (!self) return empty(packet, question);
    return answer(packet, question, self, deps.ttlSeconds ?? DEFAULT_TTL_S);
  }

  /**
   * Direct: the device wants the real site. The daemon is only in this
   * conversation because split DNS pointed the phone here, so it hands back
   * what the phone would have got anyway.
   */
  try {
    const resolve = deps.resolveReal ?? systemResolve;
    const addresses = await resolve(question.name, question.type);
    if (addresses.length === 0) return empty(packet, question);
    return answer(packet, question, addresses[0]!, deps.ttlSeconds ?? DEFAULT_TTL_S);
  } catch (error) {
    deps.logger.debug({ err: error, name: question.name }, "could not resolve upstream");
    return refuse(packet, question, RCODE_SERVFAIL);
  }
}

export interface Responder {
  readonly port: number;
  stop(): Promise<void>;
}

/**
 * Bind UDP and TCP.
 *
 * TCP because a resolver falls back to it when an answer will not fit or when
 * it is told to, and a responder that only did UDP would work until the day it
 * did not. The framing is two bytes of length, RFC 1035 §4.2.2.
 */
export async function startResponder(
  deps: ResponderDeps,
  options: { port: number; address?: string },
): Promise<Responder> {
  /**
   * The socket family follows the address it is asked to bind.
   *
   * A dual-stack `udp6` socket cannot bind `127.0.0.1` — it wants `::` or the
   * v4-mapped form — and asking it to is an `EINVAL` that says only "bind
   * EINVAL 127.0.0.1". The daemon binds a tailnet v4 address and the tests bind
   * loopback, so both are v4 in practice; `udp6` stays the default so that
   * binding nothing in particular still listens on both families.
   */
  const wantsV4 = options.address !== undefined && /^\d+\.\d+\.\d+\.\d+$/.test(options.address);
  const udp: Socket = wantsV4
    ? createSocket({ type: "udp4", reuseAddr: true })
    : createSocket({ type: "udp6", ipv6Only: false, reuseAddr: true });
  udp.on("message", (packet, remote) => {
    void respond(packet, normalise(remote.address), deps)
      .then((reply) => {
        if (reply) udp.send(reply, remote.port, remote.address);
      })
      .catch((error: unknown) => deps.logger.warn({ err: error }, "dns query failed"));
  });

  const tcp: Server = createServer((socket) => {
    const chunks: Buffer[] = [];
    // One question a connection: what a caller sends after it is read and dropped, not piled up.
    let asked = false;
    socket.on("data", (chunk) => {
      if (asked) return;
      chunks.push(chunk);
      const all = Buffer.concat(chunks);
      if (all.length < 2) return;
      const length = all.readUInt16BE(0);
      if (all.length < 2 + length) return;
      asked = true;
      void respond(all.subarray(2, 2 + length), normalise(socket.remoteAddress ?? ""), deps)
        .then((reply) => {
          if (!reply) return socket.end();
          const framed = Buffer.alloc(2 + reply.length);
          framed.writeUInt16BE(reply.length, 0);
          reply.copy(framed, 2);
          socket.end(framed);
        })
        .catch(() => socket.destroy());
    });
    socket.on("error", () => socket.destroy());
    socket.setTimeout(5_000, () => socket.destroy());
  });

  await new Promise<void>((resolve, reject) => {
    udp.once("error", reject);
    udp.bind(options.port, options.address, () => resolve());
  });
  udp.on("error", (error) => deps.logger.warn({ err: error }, "dns udp socket error"));
  /**
   * TCP follows UDP's port, not the requested one. With `port: 0` — which is
   * how the tests ask for "any free port" — binding both to 0 would give two
   * different ports and a responder that answered on one protocol at one
   * number and the other at another.
   */
  const port = udp.address().port;
  await new Promise<void>((resolve, reject) => {
    tcp.once("error", reject);
    tcp.listen(port, options.address, () => resolve());
  });
  tcp.on("error", (error) => deps.logger.warn({ err: error }, "dns tcp server error"));
  deps.logger.info({ port, domains: deps.domains() }, "dns responder listening");

  return {
    port,
    async stop() {
      await new Promise<void>((resolve) => udp.close(() => resolve()));
      await new Promise<void>((resolve) => tcp.close(() => resolve()));
    },
  };
}

/** `::ffff:100.x.y.z` is the same device as `100.x.y.z`. */
export function normalise(address: string): string {
  return address.replace(/^::ffff:/i, "");
}
