/**
 * The daemon's shutdown order: the Chromes before the HTTP server, and the
 * server bounded.
 *
 * On 3 October 2026 a live-view WebSocket nobody could close held `app.close()`
 * open until launchd killed the daemon, and the Chromes were never stopped —
 * no clean close, no stop record, five browsers killed as strays by the next
 * daemon. The second test here is that seam with a real server and a real
 * upgraded socket.
 */
import { createServer } from "node:http";
import { connect, type Socket } from "node:net";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { closeServer } from "../src/api/server.ts";
import { shutdownInOrder, type ShutdownEvent } from "../src/shutdown.ts";

function parts(over: { closeHttp?: () => Promise<void>; held?: string[] } = {}) {
  const order: string[] = [];
  const events: ShutdownEvent[] = [];
  return {
    order,
    events,
    parts: {
      stopServices: async () => void order.push("services"),
      stopChromes: async () => void order.push("chromes"),
      closeHttp: async () => {
        order.push("http");
        await (over.closeHttp ?? (async () => {}))();
      },
      heldNow: () => over.held ?? [],
      record: (event: ShutdownEvent) => {
        order.push(`record ${event.type}`);
        events.push(event);
      },
      closeStore: () => void order.push("store"),
      boundMs: 200,
    },
  };
}

describe("the order the daemon comes down in", () => {
  it("stops the services, then the Chromes, then the HTTP server, then the store", async () => {
    const { order, parts: p, events } = parts();
    const result = await shutdownInOrder(p);
    expect(order).toEqual(["services", "chromes", "http", "store"]);
    expect(result.httpForced).toBe(false);
    expect(events).toEqual([]);
  });

  it("carries on past an HTTP server that never closes, says so, and names what was open", async () => {
    const { order, parts: p, events } = parts({
      closeHttp: () => new Promise<void>(() => {}),
      held: ["live view · social-facebook (576s)"],
    });
    const began = Date.now();
    const result = await shutdownInOrder(p);
    expect(Date.now() - began).toBeLessThan(1_000);
    expect(result.httpForced).toBe(true);
    expect(order).toEqual(["services", "chromes", "http", "record daemon.shutdown_forced", "store"]);
    expect(events[0]).toMatchObject({ level: "warn", type: "daemon.shutdown_forced" });
    expect(events[0]!.msg).toContain("live view · social-facebook (576s)");
  });
});

describe("a held WebSocket", () => {
  /**
   * The real shape of the seam: Node's `closeAllConnections` closes the HTTP
   * connections it tracks, and an upgraded socket is not one of them, so
   * `server.close()` waits on it for ever. The Chromes must be stopped before
   * that wait, and the wait must end.
   */
  it("can neither delay nor skip the Chrome stops", async () => {
    const held: Socket[] = [];
    const server = createServer((_req, res) => res.end("ok"));
    server.on("upgrade", (_req, socket) => {
      socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
      held.push(socket as Socket); // and never closed, like the tab nobody could find
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as AddressInfo;

    const client = connect(port, "127.0.0.1");
    await new Promise<void>((r) => client.on("connect", r));
    client.write(
      "GET /live HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
        "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n",
    );
    await new Promise<void>((r) => client.once("data", () => r()));

    // First, that the seam is real: closing this server does not finish.
    const alone = await Promise.race([
      closeServer(server).then(() => "closed"),
      new Promise((r) => setTimeout(() => r("still open"), 300)),
    ]);
    expect(alone).toBe("still open");

    const order: string[] = [];
    let chromesStoppedAt = 0;
    const began = Date.now();
    const result = await shutdownInOrder({
      stopServices: async () => void order.push("services"),
      stopChromes: async () => {
        chromesStoppedAt = Date.now() - began;
        order.push("chromes");
      },
      closeHttp: () => closeServer(server),
      heldNow: () => ["live view · test (1s)"],
      record: (event) => void order.push(`record ${event.type}`),
      closeStore: () => void order.push("store"),
      boundMs: 300,
    });

    expect(order.indexOf("chromes")).toBeLessThan(order.indexOf("record daemon.shutdown_forced"));
    expect(chromesStoppedAt).toBeLessThan(100);
    expect(result.httpForced).toBe(true);
    expect(Date.now() - began).toBeLessThan(2_000);

    for (const socket of held) socket.destroy();
    client.destroy();
  });
});

it("is how main.ts shuts down", async () => {
  const { readFileSync } = await import("node:fs");
  const main = readFileSync("src/main.ts", "utf8");
  const shutdown = main.slice(main.indexOf("const shutdown = async"), main.indexOf('process.on("SIGINT"'));
  expect(shutdown).toContain("shutdownInOrder(");
  // The old order — app.close() awaited ahead of the supervisors — is gone.
  expect(shutdown.indexOf("stopChromes")).toBeLessThan(shutdown.indexOf("closeHttp"));
  expect(shutdown).not.toMatch(/await app\.close\(\);\s*\n\s*\/\/ Chrome is the daemon's child/);
});
