/**
 * Card SG2 (24 December 2026; the manager's decision, from the Linux worker's finding that a test named `hermes` without stand-ins would have sent real requests to api.github.com):
 * **under test no request leaves the machine.** The same thought as card SG (`src/spawn-guard.ts`, which stops a test starting a real program), for the network: every TCP connection a
 * test file's worker makes goes through `net.Socket.prototype.connect` (`fetch`'s undici, `http`, `https`, `tls`, `http2` all end there), which is wrapped so that a connection to a
 * host that is not this machine's own loopback is refused with an error that says so (the connect fails with it; a `fetch` rejects with it as the cause). Loopback is `localhost`,
 * `127.0.0.0/8`, `::1` and the mapped forms, and `0.0.0.0` (which reaches only this machine); a path (a Unix socket) is local; no host at all is `localhost`.
 *
 * It is a vitest `setupFiles` entry (vitest.config.ts), so it runs inside each test file's own worker before the file does. Nothing of the daemon's own code is changed, and no test may
 * switch it off. A test that wants a server makes one on loopback. A node the test starts through `scriptEnv()` (a daemon, a script) loads this file too (`NODE_OPTIONS=--import`).
 *
 * **What it covers, and what it does not:** the TCP connections of a node process that loaded it (the test file's own worker, or a node started through `scriptEnv()`). **DNS queries
 * and UDP are not covered** (a name is resolved by the system before the connection is judged, except where a lookup is wrapped as below), and **a program started under card SG's rules is a
 * different process and is not covered** (SG stops the real ones).
 */
import dns from "node:dns";
import net from "node:net";

const LOOPBACK_NAMES: ReadonlySet<string> = new Set(["localhost", "localhost.localdomain", "ip6-localhost", "ip6-loopback"]);

/**
 * Names that can never reach a real host (RFC 6761: `.invalid`, `.test`, `.example`, `.localhost`). A test may make one resolve to its own server on loopback with a lookup of its own (the cloud
 * lookup's tests do); a connection by such a name is let through **with its lookup checked**: an answer that is not loopback is refused. (`example.com` and its kin are real hosts and stay refused.)
 */
export function isReservedName(host: string): boolean {
  return /\.(?:invalid|test|example|localhost)$/i.test(host.trim().replace(/\.$/, "")) || /^(?:invalid|test|example)$/i.test(host.trim());
}

export function isLoopbackHost(host: string): boolean {
  const h = host.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (LOOPBACK_NAMES.has(h) || h.endsWith(".localhost")) return true;
  if (h === "::1" || h === "0:0:0:0:0:0:0:1" || h === "::" || h === "0.0.0.0") return true;
  const v4 = /^(?:::ffff:)?(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (v4) return Number(v4[1]) === 127 && [v4[2], v4[3], v4[4]].every((n) => Number(n) <= 255);
  return false;
}

/** What `Socket.prototype.connect` was asked to reach: `local` for a path, else the host (undefined = localhost). */
export function connectTarget(args: readonly unknown[]): { local: true } | { local: false; host: string | undefined } {
  let first: unknown = args[0];
  // Node's own normalised form: `[options, callback]`.
  if (Array.isArray(first)) first = first[0];
  if (first !== null && typeof first === "object") {
    const o = first as { path?: unknown; host?: unknown; hostname?: unknown };
    if (typeof o.path === "string" && o.path !== "") return { local: true };
    const host = typeof o.host === "string" ? o.host : typeof o.hostname === "string" ? o.hostname : undefined;
    return { local: false, host };
  }
  if (typeof first === "string" && Number.isNaN(Number(first))) return { local: true }; // a path
  return { local: false, host: typeof args[1] === "string" ? (args[1] as string) : undefined };
}

export const refusal = (host: string): string =>
  `a test tried to connect to ${host}: no request leaves the machine under test (card SG2); only loopback (localhost, 127.0.0.0/8, ::1) and Unix sockets are allowed. Serve what the test needs from a server of its own on 127.0.0.1.`;

/** The arguments of a connect by a reserved name, with the lookup it will use wrapped: whatever it answers must be loopback. The call's own `lookup` option, else `dns.lookup` as it is when called. */
export function checkedLookup(args: unknown[]): unknown[] {
  // `connect(port, host, callback)`: made into the options form (the name is what is looked up), so that its lookup can be wrapped.
  if (typeof args[0] === "number" || (typeof args[0] === "string" && !Number.isNaN(Number(args[0])))) {
    const callback = args.find((a) => typeof a === "function");
    args = [{ port: Number(args[0]), host: typeof args[1] === "string" ? args[1] : "localhost" }, ...(callback ? [callback] : [])];
  }
  const first = args[0];
  const options = (Array.isArray(first) ? first[0] : first) as { lookup?: unknown; host?: string } | null;
  if (options === null || typeof options !== "object") return args;
  const inner = (typeof options.lookup === "function" ? options.lookup : dns.lookup) as (...a: unknown[]) => void;
  const checked = (host: string, ...rest: unknown[]): void => {
    const done = rest.pop() as (...a: unknown[]) => void;
    inner.call(dns, host, ...rest, (error: unknown, address: unknown, family: unknown) => {
      if (error) return done(error, address, family);
      const addresses = Array.isArray(address) ? address.map((a: { address: string }) => a.address) : [String(address)];
      if (!addresses.every(isLoopbackHost)) return done(Object.assign(new Error(refusal(`${host} (which resolved to ${addresses.join(", ")})`)), { code: "ESG2_NETWORK_REFUSED" }));
      return done(error, address, family);
    });
  };
  const next = { ...options, lookup: checked };
  if (!Array.isArray(first)) return [next, ...args.slice(1)];
  const array = first.slice();
  array[0] = next;
  for (const symbol of Object.getOwnPropertySymbols(first)) (array as unknown as Record<symbol, unknown>)[symbol] = (first as unknown as Record<symbol, unknown>)[symbol];
  return [array, ...args.slice(1)];
}

const isAddress = (host: string): boolean => net.isIP(host.trim().replace(/^\[|\]$/g, "")) !== 0;
const needsCheckedLookup = (args: readonly unknown[], host: string | undefined): boolean => {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const own = first !== null && typeof first === "object" && typeof (first as { lookup?: unknown }).lookup === "function";
  return own || host === undefined || !isAddress(host);
};

/** The port a connect asks for, or null. */
export function connectPort(args: readonly unknown[]): number | null {
  let first: unknown = args[0];
  if (Array.isArray(first)) first = first[0];
  const port = first !== null && typeof first === "object" ? (first as { port?: unknown }).port : first;
  const n = typeof port === "string" ? Number(port) : port;
  return typeof n === "number" && Number.isInteger(n) ? n : null;
}

/** The daemon's own port on this machine: a test that reaches for it is reaching for the live daemon (24 December 2026). */
export const LIVE_DAEMON_PORT = 7700;

/** Where in the test's own files the connect came from: the first stack frame that is neither this file nor node's own nor a dependency. */
export function callerLine(stack: string | undefined): string {
  for (const line of (stack ?? "").split("\n").slice(1)) {
    if (line.includes("network-guard.ts") || line.includes("node:") || line.includes("node_modules") || line.includes("(native)")) continue;
    const m = /\(?((?:file:\/\/)?\/[^()\s]+:\d+:\d+)\)?\s*$/.exec(line.trim());
    if (m) return m[1]!.replace(/^file:\/\//, "");
  }
  return "(not known)";
}

/** The test that made the connect, by vitest's worker state; empty in a node a test started. */
function currentTest(): string {
  const w = (globalThis as { __vitest_worker__?: { filepath?: string; current?: { name?: string } } }).__vitest_worker__;
  return w?.filepath ? `${w.filepath}${w.current?.name ? ` > ${w.current.name}` : ""}` : "a node process a test started";
}

export const liveDaemonRefusal = (test: string, line: string): string =>
  `a test tried to connect to port ${LIVE_DAEMON_PORT} on this machine, which is the live daemon's (card SG2): test ${test}; the connect was made at ${line}. A test serves what it needs from a port of its own (listen on 0).`;

const MARK = Symbol.for("onebrowser.sg2");
const proto = net.Socket.prototype as unknown as Record<symbol, unknown> & { connect: (...a: unknown[]) => net.Socket };

if (!proto[MARK]) {
  const real = proto.connect;
  proto[MARK] = true;
  proto.connect = function (this: net.Socket, ...args: unknown[]): net.Socket {
    const target = connectTarget(args);
    if (!target.local && target.host !== undefined && !isLoopbackHost(target.host) && !isReservedName(target.host)) {
      const error = Object.assign(new Error(refusal(target.host)), { code: "ESG2_NETWORK_REFUSED" });
      // The way a failed connect reports itself: an `error` event on the socket, then it is closed; the caller's callback (if any) is not called.
      process.nextTick(() => this.destroy(error));
      return this;
    }
    // The live daemon's port on this machine: refused, naming the test and the caller's line (a path is a socket, not a port).
    if (!target.local && connectPort(args) === LIVE_DAEMON_PORT) {
      const error = Object.assign(new Error(liveDaemonRefusal(currentTest(), callerLine(new Error().stack))), { code: "ESG2_LIVE_DAEMON_REFUSED" });
      process.nextTick(() => this.destroy(error));
      return this;
    }
    // Every connect by a name that is not an address (a reserved name, `localhost` too, no host at all) or with a lookup of its own has the lookup it will use checked: what it answers must be loopback.
    if (!target.local && needsCheckedLookup(args, target.host)) return real.apply(this, checkedLookup(args) as never);
    return real.apply(this, args as never);
  };
}
