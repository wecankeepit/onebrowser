/**
 * The CDP proxy, plan section 2 and section 7.
 *
 * Headed Chrome honours `--remote-debugging-address` only in headless mode, so
 * its debugging port is bound to loopback and consumers on other machines
 * cannot reach it. The daemon has to relay the WebSocket, and that relay is
 * where a session is checked, counted, and closed. It is a requirement of how
 * Chrome works, and it is also what makes principle 1 enforceable.
 *
 * Two pieces:
 *   - `/json/version`, with `webSocketDebuggerUrl` rewritten to point back at
 *     the proxy, so `connectOverCDP` handed the proxy's http URL works.
 *   - the socket pipe itself.
 */
import { WebSocket, type RawData } from "ws";
import { cdpEndpoint } from "../chrome/cdp.ts";

export interface VersionDocument {
  Browser?: string;
  "Protocol-Version"?: string;
  "User-Agent"?: string;
  "V8-Version"?: string;
  "WebKit-Version"?: string;
  webSocketDebuggerUrl?: string;
}

/** Chrome's own /json/version for a profile, straight from loopback. */
export async function fetchVersion(cdpPort: number): Promise<VersionDocument> {
  const response = await fetch(`${cdpEndpoint(cdpPort)}/json/version`, {
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error(`chrome /json/version returned ${response.status}`);
  return (await response.json()) as VersionDocument;
}

export interface RewriteOptions {
  authority: string;
  profile: string;
  sessionId: string;
  /** Included only when the caller authenticated by query, not by header. */
  token?: string | undefined;
}

/**
 * Point the debugger URL back at the proxy. The session stays in the path so
 * that a client appending `/json/version` to the http form keeps working.
 */
export function rewriteVersion(
  document: VersionDocument,
  options: RewriteOptions,
): VersionDocument {
  const query = options.token ? `?token=${encodeURIComponent(options.token)}` : "";
  return {
    ...document,
    webSocketDebuggerUrl: `ws://${options.authority}/api/cdp/${options.profile}/${options.sessionId}${query}`,
  };
}

/** The consumer's socket, already accepted. */
export interface ConsumerSocket {
  send(data: RawData | string, options?: { binary?: boolean }): void;
  close(code?: number, reason?: string): void;
  on(event: string, listener: (...args: never[]) => void): unknown;
  off?(event: string, listener: (...args: never[]) => void): unknown;
  readyState: number;
}

export interface HeldMessages {
  /** Stop holding, and hand over whatever was said in the meantime. */
  release(): Array<{ data: RawData; binary: boolean }>;
}

/**
 * Hold what the consumer says before there is anywhere to send it.
 *
 * `connectOverCDP` starts talking the instant the socket opens, and finding
 * Chrome's debugger URL is an HTTP round trip. Anything said in that window is
 * emitted by ws with no listener attached, and a frame with no listener is
 * simply gone: Chrome never sees the command, the consumer waits forever for a
 * reply, and the connect times out. A soak on 6 September 2026 measured that at
 * about one connection in sixteen.
 *
 * So this is attached synchronously, before anything is awaited. It is the
 * whole fix: the buffering inside `pipeToChrome` was always right, it just
 * started too late.
 */
export function holdMessages(client: ConsumerSocket): HeldMessages {
  const held: Array<{ data: RawData; binary: boolean }> = [];
  const hold = (data: RawData, isBinary: boolean) => held.push({ data, binary: isBinary });
  client.on("message", hold as never);

  return {
    release() {
      client.off?.("message", hold as never);
      return held.splice(0);
    },
  };
}

export interface PipeOptions {
  client: ConsumerSocket;
  upstreamUrl: string;
  /** What `holdMessages` collected while the debugger URL was being fetched. */
  holding?: HeldMessages;
  onClose: (reason: string) => void;
}

const OPEN = 1;

export function pipeToChrome(options: PipeOptions): { close: () => void } {
  const { client } = options;
  const upstream = new WebSocket(options.upstreamUrl, { perMessageDeflate: false });
  // Anything the consumer sends before Chrome's socket is open is held rather
  // than dropped: connectOverCDP starts talking immediately.
  // Whatever the consumer said before there was anywhere to send it, first in
  // the queue and in the order it was said.
  const pending: Array<{ data: RawData; binary: boolean }> = options.holding?.release() ?? [];
  let closed = false;

  const shutdown = (reason: string) => {
    if (closed) return;
    closed = true;
    try {
      if (upstream.readyState === OPEN) upstream.close();
      else upstream.terminate();
    } catch {
      /* already gone */
    }
    try {
      if (client.readyState === OPEN) client.close(1000, reason.slice(0, 100));
    } catch {
      /* already gone */
    }
    options.onClose(reason);
  };

  upstream.on("open", () => {
    for (const message of pending.splice(0)) {
      upstream.send(message.data as Buffer, { binary: message.binary });
    }
  });
  upstream.on("message", (data: RawData, isBinary: boolean) => {
    if (client.readyState === OPEN) client.send(data, { binary: isBinary });
  });
  upstream.on("close", () => shutdown("chrome closed the connection"));
  upstream.on("error", () => shutdown("chrome connection failed"));

  client.on("message", ((data: RawData, isBinary: boolean) => {
    if (upstream.readyState === OPEN) upstream.send(data as Buffer, { binary: isBinary });
    else pending.push({ data, binary: isBinary });
  }) as never);
  client.on("close", (() => shutdown("consumer disconnected")) as never);
  client.on("error", (() => shutdown("consumer connection failed")) as never);

  return { close: () => shutdown("closed by the daemon") };
}
