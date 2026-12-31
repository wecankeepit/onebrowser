/**
 * The daemon's own `fetch` keeps to HTTP/1.1, as it did before Node 26, whose `fetch` speaks HTTP/2 wherever the other side does: all requests to a host on one
 * connection. When the line is clogged and requests with a body are cancelled by their time limit, Node 26.8.2 then packs empty frames without end inside one
 * native call (`Http2Session::SendPendingData`): nothing else runs, and memory grows by gigabytes in seconds. On 26 December 2026 a full uplink ended the daemon on
 * both computers this way. `test/http1.test.ts` says so when a Node no longer takes this.
 *
 * Node has no setting for it. Its `fetch` keeps the connections in an `Agent` on the global object, under a name shared with the undici package, and asks for it at
 * each request; another of the same kind, told `allowH2: false`, is put in its place. Only `fetch` is meant: gRPC (the queues' listeners) has its own connections.
 */
const SHARED = Symbol.for("undici.globalDispatcher.2");
/** The same for packages with an older undici: on Node 26 a wrapper around the one above. A later Node 24 (24.24) has the two as well, there the very same kind, and its `fetch` asks this one. */
const SHARED_OLD = Symbol.for("undici.globalDispatcher.1");

type Made = { constructor: new (arg: unknown) => object };

/** True once `fetch` keeps to HTTP/1.1. False where this Node keeps its connections elsewhere: the first of Node 24 do, and speak no HTTP/2 by themselves. */
export function keepToHttp1(): boolean {
  const all = globalThis as unknown as Record<symbol, Made | undefined>;
  // The first use of `fetch` makes the Agent; an address that holds its own content opens no connection.
  void fetch("data:,").catch(() => undefined);
  const made = all[SHARED];
  if (!made) return false;
  const old = all[SHARED_OLD];
  const agent = new made.constructor({ allowH2: false });
  all[SHARED] = agent as Made;
  // An Agent "around" an Agent would take that one's method `connect` for its way to connect, and every request would fail.
  if (old) all[SHARED_OLD] = (old.constructor === made.constructor ? agent : new old.constructor(agent)) as Made;
  return all[SHARED] === agent;
}
