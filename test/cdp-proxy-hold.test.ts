/**
 * What a consumer says before the daemon has anywhere to send it.
 *
 * `connectOverCDP` starts talking the instant the socket opens, and the daemon
 * has to fetch Chrome's debugger URL over HTTP before it can pipe anything.
 * Frames said in that window used to be emitted with no listener attached and
 * were simply gone: Chrome never saw the command, the consumer waited forever,
 * and the connect timed out. A soak measured it at about one connection in
 * sixteen.
 *
 * These tests stand a WebSocket server in for Chrome and drive the two halves
 * directly, so the window can be held open for as long as it takes to say
 * something into it.
 */
import { EventEmitter } from "node:events";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { WebSocketServer, type RawData } from "ws";
import { holdMessages, pipeToChrome, type ConsumerSocket } from "../src/api/cdp-proxy.ts";

let chrome: WebSocketServer;
let upstreamUrl: string;
let heardByChrome: string[] = [];
/** Every pipe a test opened, so none is left holding a socket open. */
const pipes: Array<{ close: () => void }> = [];

beforeAll(async () => {
  chrome = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  chrome.on("connection", (socket) => {
    socket.on("message", (data: RawData) => heardByChrome.push(String(data)));
  });
  await new Promise<void>((resolve) => chrome.on("listening", resolve));
  upstreamUrl = `ws://127.0.0.1:${(chrome.address() as AddressInfo).port}`;
});

afterEach(() => {
  for (const pipe of pipes.splice(0)) pipe.close();
});

afterAll(async () => {
  // close() waits for the connections to go, and a pipe holds one open.
  for (const socket of chrome.clients) socket.terminate();
  await new Promise<void>((resolve) => chrome.close(() => resolve()));
});

/** A consumer socket that is an EventEmitter, which is all the pipe needs. */
function consumer(): ConsumerSocket & EventEmitter {
  const socket = new EventEmitter() as EventEmitter & ConsumerSocket & { sent: string[] };
  socket.sent = [];
  socket.readyState = 1;
  socket.send = (data) => socket.sent.push(String(data));
  socket.close = () => {
    socket.readyState = 3;
  };
  return socket;
}

const heard = async (count: number): Promise<void> => {
  for (let waited = 0; waited < 100 && heardByChrome.length < count; waited += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

describe("a frame said before there is anywhere to send it", () => {
  beforeAll(() => {
    heardByChrome = [];
  });

  it("reaches Chrome once the pipe is up", async () => {
    heardByChrome = [];
    const client = consumer();
    const holding = holdMessages(client);

    // The window: the daemon is off fetching the debugger URL, and the consumer
    // is already talking.
    client.emit("message", Buffer.from('{"id":1,"method":"Browser.getVersion"}'), false);
    await new Promise((resolve) => setTimeout(resolve, 50));

    pipes.push(pipeToChrome({ client, upstreamUrl, holding, onClose: () => {} }));
    await heard(1);

    expect(heardByChrome).toEqual(['{"id":1,"method":"Browser.getVersion"}']);
  });

  it("keeps what was said in the order it was said", async () => {
    heardByChrome = [];
    const client = consumer();
    const holding = holdMessages(client);

    client.emit("message", Buffer.from('{"id":1}'), false);
    client.emit("message", Buffer.from('{"id":2}'), false);
    await new Promise((resolve) => setTimeout(resolve, 20));
    pipes.push(pipeToChrome({ client, upstreamUrl, holding, onClose: () => {} }));
    client.emit("message", Buffer.from('{"id":3}'), false);
    await heard(3);

    expect(heardByChrome).toEqual(['{"id":1}', '{"id":2}', '{"id":3}']);
  });

  it("is what the old shape lost", async () => {
    heardByChrome = [];
    const client = consumer();

    // No hold: exactly what the daemon did before, with the pipe attached after
    // the round trip rather than the holding attached before it.
    client.emit("message", Buffer.from('{"id":1,"method":"Browser.getVersion"}'), false);
    await new Promise((resolve) => setTimeout(resolve, 50));
    pipes.push(pipeToChrome({ client, upstreamUrl, onClose: () => {} }));
    client.emit("message", Buffer.from('{"id":2}'), false);
    await heard(1);

    // The first command is gone, which is the timeout the soak was measuring.
    expect(heardByChrome).toEqual(['{"id":2}']);
  });

  it("lets go when the connection is refused, so nothing is held for a socket that is closing", async () => {
    const client = consumer();
    const holding = holdMessages(client);
    client.emit("message", Buffer.from('{"id":1}'), false);

    expect(holding.release()).toHaveLength(1);
    // Released once, and the listener is off: nothing accumulates afterwards.
    client.emit("message", Buffer.from('{"id":2}'), false);
    expect(holding.release()).toEqual([]);
  });
});
