/** Card LC6's addition (23 December 2026): "unreachable" in the log says how the call failed, in fixed words and never in the error's own. */
import { createServer, type Server, type Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { failureKind, reachOf } from "../src/policy/reach.ts";
import { BridgeError } from "../src/seats/bridge/auth.ts";
import { BridgeFirestore } from "../src/seats/bridge/firestore.ts";

const coded = (code: string) => Object.assign(new Error(`connect ${code} 203.0.113.9:443`), { code });
const fetchFailed = (cause: unknown) => new TypeError("fetch failed", { cause });

let server: Server | null = null;
afterEach(() => new Promise<void>((done) => (server ? server.close(() => done()) : done())));
const listen = async (on: (socket: Socket) => void): Promise<string> => {
  server = createServer(on);
  await new Promise<void>((done) => server!.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
};
const store = (firestore: string) => new BridgeFirestore({ projectId: "p", region: "r", idToken: async () => "t", endpoints: { firestore } } as unknown as ConstructorParameters<typeof BridgeFirestore>[0]);

describe("how a call that got no answer failed", () => {
  it("is told from its code, however deep", () => {
    for (const [error, kind] of [
      [fetchFailed(coded("ENOTFOUND")), "no name lookup or no network"],
      [fetchFailed(coded("ENETUNREACH")), "no name lookup or no network"],
      [new DOMException("The operation was aborted due to timeout", "TimeoutError"), "no answer in time"],
      [fetchFailed(coded("UND_ERR_CONNECT_TIMEOUT")), "no answer in time"],
      [fetchFailed(coded("ECONNREFUSED")), "connection refused"],
      [fetchFailed(coded("ECONNRESET")), "connection dropped"],
      [fetchFailed(coded("UND_ERR_SOCKET")), "connection dropped"],
      [fetchFailed(coded("CERT_HAS_EXPIRED")), "another failure"],
      ["gone", "another failure"],
      [undefined, "another failure"],
    ] as const) expect(failureKind(error), String((error as Error)?.message)).toBe(kind);
  });

  it("of several addresses tried together, an IPv6 with no route does not hide what the IPv4 met, and the first kind is only ever reachOf's", () => {
    const mixed = Object.assign(new AggregateError([coded("ENETUNREACH"), coded("ETIMEDOUT")]), { code: "ENETUNREACH" });
    expect(failureKind(fetchFailed(mixed))).toBe("no answer in time");
    expect(reachOf(fetchFailed(mixed))).toBe("ambiguous");
    expect(failureKind(fetchFailed(new AggregateError([coded("ENETUNREACH"), coded("ENETUNREACH")])))).toBe("no name lookup or no network");
  });

  it("stands behind the words that were there, with no address in it", async () => {
    const at = await listen((socket) => socket.destroy());
    const said = (await store(at).get("a/b").catch((e: Error) => e)) as Error;
    expect(said).toBeInstanceOf(BridgeError);
    expect(said.message).toBe("firestore: unreachable, connection dropped");
    expect(new BridgeError("storage", "unreachable", "not paired").message).toBe("storage: unreachable not paired");
    expect(new BridgeError("firestore", 403, "PERMISSION_DENIED").message).toBe("firestore: 403 PERMISSION_DENIED");
  });
});
