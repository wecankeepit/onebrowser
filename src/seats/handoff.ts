/**
 * The handoff way for a seat's files (card x1, plan 35f8cc7): a third way in, beside `input` (the driver's file_upload)
 * and `paste` (the pasteboard). A small extension of ours in the owner's Chrome (`extension/`) takes a File from the
 * daemon and sets it on the site's own upload input, as the site's own upload does; no clipboard, no chooser.
 *
 * What the daemon holds for it is a register of references. A reference is 128 random bits, issued for one file of one
 * running turn, valid only while the turn runs (and for at most HANDOFF_MAX_USES requests, so that a frame the page removes can be
 * followed by one asking for the rest, card x4c), and names the file in the turn's own folder; nothing the page
 * says (a path, a URL) ever reaches a file. The route serves the bytes, the name and the type for a reference, from an offset where asked, to a
 * request that carries the extension's own Origin (a page's request carries its own site's and is refused), from this
 * Mac. A reference is never in a log line, an event or a record: it travels in a POST body, and nothing here writes it.
 */
import { createReadStream, statSync } from "node:fs";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { basename } from "node:path";
import { randomBytes } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import { arrivalOf } from "../api/whoami.ts";

/** The extension's id, fixed by the `key` in `extension/manifest.json` (a test derives one from the other). */
export const HANDOFF_EXTENSION_ID = "dcajjojoagobaejpdknhhhcfepnaacnh";
/** The one Origin the route serves. */
export const HANDOFF_ORIGIN = `chrome-extension://${HANDOFF_EXTENSION_ID}`;
/** The route: a POST whose text body is the reference. */
export const HANDOFF_PATH = "/api/handoff";
/** The header carrying the file's name, URI-encoded. */
export const HANDOFF_NAME_HEADER = "x-onebrowser-name";
/** A reference as issued: 32 lower-case hex digits. */
export const HANDOFF_REF = /^[0-9a-f]{32}$/;
/** The header carrying the offset a body is served from (card x4c; 0 for the whole file), and the one carrying the file's whole size. */
export const HANDOFF_OFFSET_HEADER = "x-onebrowser-offset";
export const HANDOFF_SIZE_HEADER = "x-onebrowser-size";
/** The longest a reference stands when its turn does not end it first (a turn's own deadline is shorter). */
export const HANDOFF_TTL_MS = 30 * 60_000;
/** Card x4c: a reference serves at most this many requests (the extension's 12 frames a file, and room for one more look). */
export const HANDOFF_MAX_USES = 14;

interface Entry {
  file: string;
  mime: string;
  expires: number;
  uses: number;
}

/** A reference's file, as the route serves it. */
export interface Handoff {
  file: string;
  name: string;
  mime: string;
  bytes: number;
}

export class Handoffs {
  readonly #refs = new Map<string, Entry>();
  readonly #now: () => number;
  /** Counts only: what the register has done, for a record that holds no reference. */
  readonly counts = { issued: 0, served: 0, refused: 0, expired: 0, bytesServed: 0, cut: 0, bytesCut: 0, resumed: 0 };

  readonly #makeRef: () => string;

  /** `makeRef` is for a test that needs a reference its scripted page can name; the daemon's is 128 random bits. */
  constructor(now: () => number = Date.now, makeRef: () => string = () => randomBytes(16).toString("hex")) {
    this.#now = now;
    this.#makeRef = makeRef;
  }

  /** A reference for one file of a running turn, valid until `ttlMs`, `revoke` or HANDOFF_MAX_USES requests. */
  issue(file: string, mime: string, ttlMs: number = HANDOFF_TTL_MS): string {
    const ref = this.#makeRef();
    this.#refs.set(ref, { file, mime, expires: this.#now() + ttlMs, uses: 0 });
    this.counts.issued++;
    return ref;
  }

  /** The turn is over: its references end, used or not. */
  revoke(refs: readonly string[]): void {
    for (const ref of refs) this.#refs.delete(ref);
  }

  /**
   * The file a reference names, for a request. Card x4c: a reference serves its turn's file more than once, so that a frame the
   * page removes can be followed by one asking for the rest from an offset; it ends with the turn (`revoke`), at its time, or after
   * HANDOFF_MAX_USES requests. Null for an unknown, ended or expired one, or one whose file is gone.
   */
  take(ref: string): Handoff | null {
    const entry = this.#refs.get(ref);
    if (!entry) return null;
    if (entry.expires <= this.#now()) {
      this.#refs.delete(ref);
      this.counts.expired++;
      return null;
    }
    if (++entry.uses > HANDOFF_MAX_USES) {
      this.#refs.delete(ref);
      return null;
    }
    try {
      const stat = statSync(entry.file);
      if (!stat.isFile()) {
        this.#refs.delete(ref);
        return null;
      }
      return { file: entry.file, name: basename(entry.file), mime: entry.mime, bytes: stat.size };
    } catch {
      this.#refs.delete(ref);
      return null;
    }
  }

  /** How many references stand (for a test, and the end-of-turn check that none do). */
  get standing(): number {
    return this.#refs.size;
  }
}

/**
 * Whether a request came from this Mac itself, by the daemon's own reading (`arrivalOf`, the one `operatorHere` uses): a
 * loopback peer carrying forwarding headers is `tailscale serve` relaying a tailnet request, and is not this Mac.
 */
export function isLocal(request: Pick<FastifyRequest, "headers" | "ip">): boolean {
  return arrivalOf(request.headers as Record<string, unknown>, request.ip) === "loopback";
}

/**
 * The route. It authenticates itself (it is on the daemon's list of paths that do, beside the token's): the extension holds
 * no token, so what admits a request is all of: from this Mac, the extension's own Origin, a reference the register issued
 * and has not ended. Any other answers 403 or 404 with no word about why, and never the reference.
 */
export function registerHandoffRoute(
  app: { post: (path: string, handler: (request: FastifyRequest, reply: FastifyReply) => unknown) => unknown },
  handoffs: Handoffs,
  origin: string = HANDOFF_ORIGIN,
  log?: { info: (object: Record<string, number>, message: string) => void; warn: (object: Record<string, number>, message: string) => void },
): void {
  app.post(HANDOFF_PATH, async (request, reply) => {
    if (!isLocal(request) || request.headers.origin !== origin) {
      handoffs.counts.refused++;
      return reply.code(403).send({ error: "forbidden" });
    }
    // The body is the reference, and for a resumption (card x4c) the offset to serve from after it, on the next line.
    const [refText = "", fromText = "0"] = (typeof request.body === "string" ? request.body.trim() : "").split(/\s+/);
    const found = HANDOFF_REF.test(refText) && /^\d{1,15}$/.test(fromText) ? handoffs.take(refText) : null;
    if (!found) {
      handoffs.counts.refused++;
      return reply.code(404).send({ error: "no_such_handoff" });
    }
    const from = Number(fromText);
    if (from > found.bytes) {
      handoffs.counts.refused++;
      return reply.code(416).send({ error: "bad_offset" });
    }
    handoffs.counts.served++;
    if (from > 0) handoffs.counts.resumed++;
    // Card x4a: how far the file got, counts only (never the reference, the name or the path): the bytes passed to the socket, and
    // on a close before the end the bytes sent of the bytes there were.
    let sent = 0;
    const started = Date.now();
    const counter = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        sent += chunk.length;
        done(null, chunk);
      },
    });
    reply.raw.once("close", () => {
      const ms = Date.now() - started;
      if (sent >= found.bytes - from && reply.raw.writableFinished) {
        handoffs.counts.bytesServed += sent;
        log?.info({ bytes: sent, from, ms }, "handoff served");
      } else {
        handoffs.counts.cut++;
        handoffs.counts.bytesCut += sent;
        log?.warn({ sent, from, of: found.bytes, ms }, "handoff closed before the end");
      }
    });
    void pipeline(createReadStream(found.file, { start: from }), counter).catch(() => undefined);
    return reply
      .code(200)
      .header("content-type", found.mime)
      .header("content-length", String(found.bytes - from))
      .header(HANDOFF_OFFSET_HEADER, String(from))
      .header(HANDOFF_SIZE_HEADER, String(found.bytes))
      .header(HANDOFF_NAME_HEADER, encodeURIComponent(found.name))
      .header("cache-control", "no-store")
      .send(counter);
  });
}
