/** An error on the responder's own sockets after they are bound is logged, every time: unheard, it ends the process. */
import { describe, expect, it, vi } from "vitest";
import type { EventEmitter } from "node:events";

const made = vi.hoisted(() => [] as unknown[]);
vi.mock("node:dgram", async (original) => {
  const real = await original<typeof import("node:dgram")>();
  return { ...real, createSocket: (options: never) => made[made.push(real.createSocket(options)) - 1] };
});
vi.mock("node:net", async (original) => {
  const real = await original<typeof import("node:net")>();
  return { ...real, createServer: (listener: never) => made[made.push(real.createServer(listener)) - 1] };
});
const { startResponder } = await import("../src/dns/responder.ts");

describe("the DNS responder's sockets", () => {
  it("hears a second error as it does a first, on UDP and on TCP", async () => {
    const warned: string[] = [];
    const logger = { info() {}, warn: (_: unknown, message: string) => warned.push(message) };
    const responder = await startResponder({ logger, domains: () => [] } as never, { port: 0, address: "127.0.0.1" });
    expect(made).toHaveLength(2);
    for (const socket of made as EventEmitter[]) {
      socket.emit("error", new Error("send EHOSTUNREACH"));
      socket.emit("error", new Error("send EHOSTUNREACH"));
    }
    expect(warned).toEqual(["dns udp socket error", "dns udp socket error", "dns tcp server error", "dns tcp server error"]);
    await responder.stop();
  });
});
