/**
 * Opening the dashboard signed in (card NU3b; docs/api.md, "a one-time code"): the setup, which can read the token file, asks for a code; the page it
 * opens trades the code for the token. The token itself is never in an address, on a command line or on the clipboard.
 *
 * Codes live in this object and nowhere else: a restart forgets them. They are never logged, recorded or put in a refusal.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { tokenMatches } from "./auth.ts";
import { arrivalOf, tailscaleHeaders } from "./whoami.ts";

export const SIGN_IN_REDEEM_PATH = "/api/sign-in/redeem";
export const SIGN_IN_CODE_MS = 60_000;
/** Unused codes held at once: a setup run twice in a minute, not a list that can grow. */
export const SIGN_IN_CODES_HELD = 4;

const digest = (value: string): Buffer => createHash("sha256").update(value).digest();

export class SignInCodes {
  readonly #held: { digest: Buffer; until: number }[] = [];
  readonly #now: () => number;

  constructor(now: () => number = () => performance.now()) {
    this.#now = now;
  }

  issue(): string {
    const code = randomBytes(32).toString("base64url");
    this.#held.push({ digest: digest(code), until: this.#now() + SIGN_IN_CODE_MS });
    while (this.#held.length > SIGN_IN_CODES_HELD) this.#held.shift();
    return code;
  }

  /** True once, for a code issued here and not yet a minute old. Every held code is compared, each in constant time. */
  redeem(code: string): boolean {
    const presented = digest(code);
    let found = -1;
    this.#held.forEach((held, index) => {
      if (timingSafeEqual(held.digest, presented) && held.until > this.#now()) found = index;
    });
    if (found === -1) return false;
    this.#held.splice(found, 1);
    return true;
  }
}

/** A request made on this computer to 127.0.0.1 itself, not passed on by anything. */
export function fromThisComputer(request: Pick<FastifyRequest, "ip" | "headers">): boolean {
  const headers = request.headers as Record<string, unknown>;
  return (request.ip ?? "").replace(/^::ffff:/, "") === "127.0.0.1" && arrivalOf(headers, request.ip) === "loopback" && Object.keys(tailscaleHeaders(headers)).length === 0;
}

/** The dashboard's own page, asking the address it was loaded from: a page elsewhere has another Origin, and a renamed address has another Host. */
export function fromThePage(headers: { host?: string | undefined; origin?: string | string[] | undefined }): boolean {
  const host = headers.host ?? "";
  return /^127\.0\.0\.1(:\d{1,5})?$/.test(host) && headers.origin === `http://${host}`;
}

export interface SignInDeps {
  token: string;
  codes: SignInCodes;
  record: (event: { level: "info"; type: string; msg: string }) => void;
}

export function registerSignInRoutes(app: Pick<FastifyInstance, "register">, deps: SignInDeps): void {
  const forbidden = (reply: FastifyReply, message: string) => reply.code(403).header("cache-control", "no-store").send({ error: "forbidden", message });
  void app.register(async (scope) => {
    // The body is read here, so a bad one is a fixed sentence: the default error quotes what was sent, and what is sent is the code.
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser("*", { parseAs: "string", bodyLimit: 1024 }, (_request, body, done) => done(null, body));

    scope.post("/api/sign-in/code", async (request, reply) => {
      // The token itself, whatever else the guard before this would accept.
      const presented = /^Bearer\s+(\S+)$/i.exec(request.headers.authorization ?? "")?.[1];
      if (!presented || !tokenMatches(deps.token, presented) || !fromThisComputer(request)) return forbidden(reply, "a sign-in code is given on this computer, to the token only");
      return reply.code(201).header("cache-control", "no-store").send({ code: deps.codes.issue(), expires_in_s: SIGN_IN_CODE_MS / 1000 });
    });

    scope.post(SIGN_IN_REDEEM_PATH, async (request, reply) => {
      const refused = () => forbidden(reply, "that sign-in did not work; paste the key instead, or run the setup again");
      if (!fromThisComputer(request) || !fromThePage(request.headers)) return refused();
      if (!/^application\/json\s*(;|$)/i.test(request.headers["content-type"] ?? "")) return reply.code(415).send({ error: "unsupported_media_type", message: "the body must be JSON" });
      let code: unknown = null;
      try {
        const body = JSON.parse(request.body as string) as Record<string, unknown>;
        if (body && typeof body === "object" && Object.keys(body).length === 1) code = body["code"];
      } catch {
        // said below
      }
      if (typeof code !== "string") return reply.code(400).send({ error: "bad_request", message: 'the body is {"code": "…"}' });
      if (!deps.codes.redeem(code)) return refused();
      deps.record({ level: "info", type: "auth.page_sign_in", msg: "the dashboard on this computer was signed in with a one-time code" });
      return reply.header("cache-control", "no-store").send({ token: deps.token });
    });
  });
}
