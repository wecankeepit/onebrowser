/**
 * The CDP client's two failure modes, against a real socket.
 *
 * **A wait that cannot fail is a hang**, and until now every bounded wait in
 * this daemon ran on a client that bounded nothing: `#pending` settled only
 * when Chrome answered and drained only on socket close, so an unanswered id on
 * an open socket waited for ever.
 *
 * Tested against a real `ws` server rather than a fake, because the subject is
 * socket behaviour — what happens when a reply never comes, and what happens
 * when a detach arrives instead. A fake would encode what I think those look
 * like, which is the failure this file exists downstream of.
 */
import { afterEach, describe, expect, it } from "vitest";
import { WebSocketServer, type WebSocket as ServerSocket } from "ws";
import { CdpClient, CdpTimeout } from "../src/chrome/cdp-client.ts";

let servers: WebSocketServer[] = [];
let clients: CdpClient[] = [];

afterEach(async () => {
  for (const client of clients) client.close?.();
  for (const server of servers) await new Promise<void>((r) => server.close(() => r()));
  servers = [];
  clients = [];
});

/** A CDP endpoint whose replies this test decides, one message at a time. */
async function endpoint(onMessage: (socket: ServerSocket, message: Record<string, unknown>) => void) {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  servers.push(server);
  await new Promise<void>((r) => server.once("listening", () => r()));
  server.on("connection", (socket) => {
    socket.on("message", (data) => onMessage(socket, JSON.parse(String(data))));
  });
  const { port } = server.address() as { port: number };
  return `ws://127.0.0.1:${port}`;
}

async function connected(url: string, timeoutMs: number) {
  const client = new CdpClient({ timeoutMs });
  clients.push(client);
  await client.connect(url);
  return client;
}

describe("a reply that never comes", () => {
  it("gives up, naming the call and how long it waited", async () => {
    // Accepts, acknowledges nothing — which is exactly what `Page.enable` does
    // on a tab whose navigation never commits.
    const url = await endpoint(() => {});
    const client = await connected(url, 120);

    const failure = await client.send("Page.enable").catch((error: unknown) => error as Error);

    expect(failure).toBeInstanceOf(CdpTimeout);
    expect(failure.message).toContain("Page.enable");
    expect(failure.message, "the elapsed time is the other half of the diagnosis").toMatch(
      /in \d+ms/,
    );
  });

  it("does not give up on a call that is answered", async () => {
    const url = await endpoint((socket, message) => {
      socket.send(JSON.stringify({ id: message["id"], result: { ok: true } }));
    });
    const client = await connected(url, 120);

    await expect(client.send("Target.getTargets")).resolves.toEqual({ ok: true });

    /**
     * And the timer really was cleared: a reply that settles a call must not
     * leave a rejection to fire afterwards, which would surface as an unhandled
     * rejection long after the caller had gone.
     */
    await new Promise((resolve) => setTimeout(resolve, 250));
  });
});

describe("a session that is detached under an outstanding call", () => {
  /**
   * **Known dead, not merely late.** Chrome sends no reply for a detached
   * session's calls, ever — so without this they sit until the bound gives up,
   * which is correct but slower and reported as a timeout rather than as *the
   * session went away*.
   */
  it("rejects that session's calls at once, and says the session went", async () => {
    let seen: Record<string, unknown> | null = null;
    const url = await endpoint((socket, message) => {
      seen = message;
      // The session vanishes instead of answering.
      socket.send(
        JSON.stringify({
          method: "Target.detachedFromTarget",
          params: { sessionId: "S1" },
        }),
      );
    });
    // A bound long enough that a timeout cannot be what settles this.
    const client = await connected(url, 30_000);

    const failure = await client
      .send("Page.enable", {}, "S1")
      .catch((error: unknown) => error as Error);

    expect(seen, "the call never reached the socket").not.toBeNull();
    expect(failure).toBeInstanceOf(CdpTimeout);
    expect(failure.message).toContain("detached");
    expect(failure.message, "which call died with it").toContain("Page.enable");
  });

  it("leaves another session's calls alone", async () => {
    const url = await endpoint((socket, message) => {
      // Only S1 goes away; S2's call is answered a moment later.
      if (message["sessionId"] === "S1") {
        socket.send(
          JSON.stringify({ method: "Target.detachedFromTarget", params: { sessionId: "S1" } }),
        );
        return;
      }
      setTimeout(
        () => socket.send(JSON.stringify({ id: message["id"], result: { survived: true } })),
        50,
      );
    });
    const client = await connected(url, 30_000);

    const doomed = client.send("Page.enable", {}, "S1").catch((error: unknown) => error as Error);
    const other = client.send("Page.enable", {}, "S2");

    expect(await doomed).toBeInstanceOf(CdpTimeout);
    expect(
      await other,
      "a detach on one session took down a call on another",
    ).toEqual({ survived: true });
  });
});

/**
 * **A detach must follow the navigation, not the caller.**
 *
 * `Target.detachFromTarget` on a session whose `Page.navigate` Chrome has not
 * answered tears the navigation down mid-flight, and a fresh attach to that
 * target afterwards can be handed a session that never answers — eight seconds
 * of nothing with the target still alive, which is the failure this repairs.
 *
 * Held in the client rather than at the seven call sites because one of them is
 * **concurrent**: the owner types an address and puts the tablet down, and
 * the navigate and the socket close are two separate events. No `finally` can
 * order those. `#pending` already knows which session every call belongs to.
 */
describe("a detach requested while the session is still navigating", () => {
  /** Every message the endpoint received, in order, so "not sent" is checkable. */
  function recorder() {
    const seen: Array<Record<string, unknown>> = [];
    let reply: ((message: Record<string, unknown>) => void) | null = null;
    return {
      seen,
      methods: () => seen.map((m) => m["method"]),
      answer(fn: (message: Record<string, unknown>) => void) {
        reply = fn;
      },
      onMessage(socket: ServerSocket, message: Record<string, unknown>) {
        seen.push(message);
        reply?.(message);
        void socket;
      },
    };
  }

  it("holds the detach back until the navigation settles, then sends it", async () => {
    const rec = recorder();
    const url = await endpoint(rec.onMessage);
    const client = await connected(url, 5_000);

    // Caught, not ignored: `afterEach` closes the client and every call still
    // outstanding rejects, which vitest reports as an unhandled rejection and
    // is the same "a failure nobody is listening to" this file is about.
    const navigating = client.send("Page.navigate", { url: "https://example.org/" }, "S1");
    const detaching = client.send("Target.detachFromTarget", { sessionId: "S1" }).catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 150));

    expect(
      rec.methods(),
      "the detach went out while the navigation was still running, which is the defect",
    ).toEqual(["Page.navigate"]);

    // Chrome answers the navigation; only now may the detach follow it.
    const navigateId = rec.seen[0]!["id"];
    rec.answer(() => undefined);
    (servers[servers.length - 1]!.clients.values().next().value as ServerSocket).send(
      JSON.stringify({ id: navigateId, result: { frameId: "F1" } }),
    );
    await navigating;
    await new Promise((resolve) => setTimeout(resolve, 150));

    expect(rec.methods()).toEqual(["Page.navigate", "Target.detachFromTarget"]);
    void detaching;
  });

  /** Nothing is held when nothing is in flight: the ordinary path is untouched. */
  it("sends a detach at once when that session is not navigating", async () => {
    const rec = recorder();
    const url = await endpoint(rec.onMessage);
    const client = await connected(url, 5_000);

    void client.send("Page.navigate", { url: "https://example.org/" }, "S1").catch(() => undefined);
    void client.send("Target.detachFromTarget", { sessionId: "S2" }).catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 150));

    expect(rec.methods()).toEqual(["Page.navigate", "Target.detachFromTarget"]);
  });

  /**
   * A session Chrome has already taken has nothing left to detach, so the held
   * detach is dropped rather than sent — sending it would earn an error for a
   * session that is gone, which is noise about our own bookkeeping.
   */
  it("drops the detach when the session goes while it waits", async () => {
    const rec = recorder();
    const url = await endpoint(rec.onMessage);
    const client = await connected(url, 5_000);

    void client.send("Page.navigate", { url: "https://example.org/" }, "S1").catch(() => undefined);
    const detaching = client.send("Target.detachFromTarget", { sessionId: "S1" });
    await new Promise((resolve) => setTimeout(resolve, 100));

    (servers[servers.length - 1]!.clients.values().next().value as ServerSocket).send(
      JSON.stringify({ method: "Target.detachedFromTarget", params: { sessionId: "S1" } }),
    );

    await expect(detaching, "a detach for a session that is gone should simply be done").resolves.toEqual({});
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(rec.methods(), "it detached a session Chrome had already taken").toEqual(["Page.navigate"]);
  });
});
