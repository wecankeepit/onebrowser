/**
 * The order the daemon comes down in, and the bound on the part that can hang.
 *
 * Until 3 October 2026 the shutdown closed the HTTP server before stopping the
 * Chromes, and Fastify's `app.close()` waits for every open connection. A
 * live-view WebSocket that never closed — a tailnet tab the owner could no
 * longer find — held it open for the five seconds launchd allowed, launchd
 * killed the daemon, and the Chromes were never stopped: no `Browser.close`,
 * so the last half minute of cookies went unwritten, no `profile.stopped`
 * record, and the next daemon killed all five as strays (49 processes).
 *
 * So: the services that could start new work first, then **the Chromes** —
 * which need nothing from HTTP — and only then the HTTP server, given
 * `HTTP_CLOSE_BOUND_MS` to close before the daemon carries on without it.
 *
 * The bound is a race rather than Fastify's `forceCloseConnections`: that
 * option closes the HTTP connections Node tracks, and an upgraded WebSocket —
 * the live view — is not one of them. A race does not care what is holding
 * the server open.
 */

/** How long the HTTP server gets to close once the Chromes are down. */
export const HTTP_CLOSE_BOUND_MS = 2000;

export interface ShutdownEvent {
  level: "info" | "warn";
  type: string;
  msg: string;
}

export interface ShutdownParts {
  /** Timers, watchers, granted sessions, the consumer, the config watcher. */
  stopServices(): Promise<void>;
  /** Every supervisor's `stop()`: Browser.close, then the signals. */
  stopChromes(): Promise<void>;
  /** The HTTP servers and the Fastify app. May never resolve. */
  closeHttp(): Promise<void>;
  /** What is open right now, in the activity log's words ("live view · x (576s)"). */
  heldNow(): string[];
  record(event: ShutdownEvent): void;
  closeStore(): void;
  boundMs?: number;
}

export async function shutdownInOrder(parts: ShutdownParts): Promise<{ httpForced: boolean }> {
  await parts.stopServices();
  // Read before anything closes: once the server is torn down the activity
  // that was holding it is gone, and so is its name.
  const held = parts.heldNow();
  await parts.stopChromes();

  const bound = parts.boundMs ?? HTTP_CLOSE_BOUND_MS;
  let timer: NodeJS.Timeout | undefined;
  const closed = await Promise.race([
    parts.closeHttp().then(
      () => true,
      () => true,
    ),
    new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), bound);
    }),
  ]);
  clearTimeout(timer);

  if (!closed) {
    parts.record({
      level: "warn",
      type: "daemon.shutdown_forced",
      msg:
        `the HTTP server did not close within ${bound} ms of the Chromes stopping; carried on without it` +
        (held.length > 0 ? `. Open when the shutdown began: ${held.join(", ")}` : ""),
    });
  }
  parts.closeStore();
  return { httpForced: !closed };
}
