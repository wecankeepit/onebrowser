/**
 * A request as this computer's own page sends it (src/api/press.ts), for a test that uses `inject`: that opens no connection, so the port the daemon would
 * read off it is put in, and the headers are what the browser adds.
 */

/**
 * Whose computer the test is on, for `farEnd`: one person's, whatever the computer that runs it. Without it the answer is that computer's own, and where it has
 * several accounts a request with no connection behind it is rightly refused.
 */
export const ONE_ACCOUNT = { others: async () => false };
export const SEVERAL_ACCOUNTS = { others: async () => true };

export const FROM_THE_PAGE = { host: "127.0.0.1:7700", origin: "http://127.0.0.1:7700", "sec-fetch-site": "same-origin" } as const;

/** `app` is any Fastify, whatever its logger, which its own type would tell apart. */
export function injectAsOnPort(app: { addHook: unknown }, port = 7700): void {
  (app as { addHook: (name: "onRequest", hook: (request: { raw: { socket: unknown } }) => Promise<void>) => void }).addHook("onRequest", async (request) => {
    const socket = request.raw.socket as { localPort?: number } | null;
    if (socket && socket.localPort === undefined) Object.defineProperty(socket, "localPort", { value: port, configurable: true });
  });
}
