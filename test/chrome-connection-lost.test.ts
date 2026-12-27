/**
 * The daemon's own connection to Chrome is lost while Chrome goes on (a bad frame, a reset): the process must not end, the supervisor must hear
 * of it and not believe the connection alive, and Chrome is ended so that the usual crash path starts it again. No browser is started: the
 * launch is a stand-in and the endpoint is a `ws` server here.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Socket } from "node:net";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer, type WebSocket as ServerSocket } from "ws";

const stand = await vi.hoisted(async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cdp-lost-")));
  process.env["ONEBROWSER_DATA_DIR"] = dir;
  return { dir, endpoint: "", launches: 0, kills: [] as string[], ignoreTerm: false, pid: null as number | null, exit: (() => {}) as () => void };
});

vi.mock("../src/chrome/binary.ts", () => ({ findChrome: () => "/no/such/chrome" }));
vi.mock("../src/chrome/launch.ts", () => ({
  findBrowserPid: async () => null,
  launchChrome: () => {
    stand.launches += 1;
    let listener: (code: number | null, signal: null) => void = () => {};
    let gone = false;
    stand.exit = () => {
      if (gone) return;
      gone = true;
      listener(null, null);
    };
    return {
      mode: "spawn",
      pid: stand.pid,
      stderr: null,
      onExit: (heard: typeof listener) => (listener = heard),
      onError: () => {},
      kill: (signal: string) => {
        stand.kills.push(signal);
        if (signal === "SIGKILL" || !stand.ignoreTerm) setTimeout(stand.exit, 10);
      },
      whenReady: async () => {},
      release: () => {},
    };
  },
}));
vi.mock("../src/chrome/cdp.ts", async (original) => ({
  ...(await original<typeof import("../src/chrome/cdp.ts")>()),
  waitForCdp: async () => ({ Browser: "Stand-in", webSocketDebuggerUrl: stand.endpoint }),
  connectOverCdp: async () => ({ close: async () => {} }),
}));
vi.mock("../src/chrome/stale.ts", async (original) => ({
  ...(await original<typeof import("../src/chrome/stale.ts")>()),
  profileMemoryMb: async () => null,
  profileFootprintMb: async () => null,
}));

const { ChromeSupervisor } = await import("../src/chrome/supervisor.ts");
const { CdpClient } = await import("../src/chrome/cdp-client.ts");

const quiet = { debug() {}, info() {}, warn() {}, error() {}, child: () => quiet };
let servers: WebSocketServer[] = [];
let supervisors: InstanceType<typeof ChromeSupervisor>[] = [];

async function endpoint(): Promise<{ url: string; peers: ServerSocket[] }> {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  servers.push(server);
  await new Promise<void>((r) => server.once("listening", () => r()));
  const peers: ServerSocket[] = [];
  server.on("connection", (socket) => peers.push(socket));
  return { url: `ws://127.0.0.1:${(server.address() as { port: number }).port}`, peers };
}

/** The bytes under a peer's socket, to say what `ws` itself would not. */
const wire = (peer: ServerSocket): Socket => (peer as unknown as { _socket: Socket })._socket;
const BAD_FRAME = (peer: ServerSocket) => wire(peer).write(Buffer.from([0xf1, 0x00])); // reserved bits set
const RESET = (peer: ServerSocket) => wire(peer).resetAndDestroy();

async function running() {
  const chrome = await endpoint();
  stand.endpoint = chrome.url;
  Object.assign(stand, { launches: 0, kills: [], ignoreTerm: false });
  const supervisor = new ChromeSupervisor({
    profile: { id: "lost", cdp_port: 1, window: "parked", class: "anon" } as never,
    logger: quiet as never,
    headless: true,
    userDataDir: join(stand.dir, "profiles", "lost"),
    cdpLostGraceMs: 50,
    backoffBaseMs: 60_000,
  });
  supervisors.push(supervisor);
  const events: string[] = [];
  supervisor.on("event", (event: { type: string }) => events.push(event.type));
  await supervisor.start();
  await vi.waitFor(() => expect(chrome.peers).toHaveLength(1));
  expect(supervisor.state).toBe("running");
  expect(supervisor.cdp?.connected).toBe(true);
  return { supervisor, events, peer: chrome.peers[0]! };
}

afterEach(async () => {
  for (const supervisor of supervisors) await supervisor.stop();
  for (const server of servers) await new Promise<void>((r) => server.close(() => r()));
  supervisors = [];
  servers = [];
});
afterAll(() => rmSync(stand.dir, { recursive: true, force: true }));

describe("a connection to Chrome that is lost while Chrome goes on", () => {
  for (const [name, lose] of [["a bad frame", BAD_FRAME], ["a reset", RESET]] as const) {
    it(`${name}: the client hears it, ends itself at once, and says it is closed`, async () => {
      const chrome = await endpoint();
      const client = new CdpClient();
      await client.connect(chrome.url);
      await vi.waitFor(() => expect(chrome.peers).toHaveLength(1));
      const call = client.send("Page.enable").catch((error: Error) => error.message);
      const closed = new Promise<void>((r) => client.once("close", () => r()));
      lose(chrome.peers[0]!);
      await closed;
      expect(client.connected).toBe(false);
      // `ws` keeps a reset to itself (no "error"); a bad frame it says.
      if (lose === BAD_FRAME) expect(client.lost).toBeTruthy();
      expect(await call).toBe("the CDP connection closed");
    }, 5_000);

    it(`${name}: the supervisor hands out no connection, ends Chrome and counts it as a crash`, async () => {
      const { supervisor, events, peer } = await running();
      lose(peer);
      await vi.waitFor(() => expect(supervisor.cdp).toBeNull());
      await vi.waitFor(() => expect(supervisor.state).toBe("crashed"), { timeout: 3_000 });
      expect(stand.kills).toEqual(["SIGTERM"]);
      expect(events).toContain("profile.connection_lost");
      expect(events).toContain("profile.crashed");
      expect(stand.launches).toBe(1);
    });
  }

  it("a Chrome that does not go at SIGTERM is killed", async () => {
    const { supervisor, peer } = await running();
    stand.ignoreTerm = true;
    RESET(peer);
    await vi.waitFor(() => expect(supervisor.state).toBe("crashed"), { timeout: 8_000 });
    expect(stand.kills).toEqual(["SIGTERM", "SIGKILL"]);
  }, 12_000);

  it("our own stop, begun while Chrome is being ended, has its whole grace before SIGKILL", async () => {
    // A stop waits on a process id. This one only sleeps: every signal goes to the stand-in's own `kill`.
    const sleeper = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    try {
      stand.pid = sleeper.pid!;
      const { supervisor, peer } = await running();
      stand.ignoreTerm = true;
      RESET(peer);
      await vi.waitFor(() => expect(stand.kills).toEqual(["SIGTERM"]));
      const ending = Date.now();
      await new Promise((r) => setTimeout(r, 1_500));
      const stopped = supervisor.stop();
      // Past the five seconds the loss gave it, short of the five the stop gives it.
      await new Promise((r) => setTimeout(r, ending + 5_700 - Date.now()));
      expect(stand.kills).toEqual(["SIGTERM", "SIGTERM"]);
      await stopped;
      expect(stand.kills).toEqual(["SIGTERM", "SIGTERM", "SIGKILL"]);
    } finally {
      stand.pid = null;
      sleeper.kill("SIGKILL");
    }
  }, 15_000);

  it("a Chrome that is exiting is left to exit: nothing is sent to it", async () => {
    const { supervisor, events, peer } = await running();
    RESET(peer);
    stand.exit();
    await new Promise((r) => setTimeout(r, 200));
    expect(supervisor.state).toBe("crashed");
    expect(stand.kills).toEqual([]);
    expect(events).not.toContain("profile.connection_lost");
  });

  it("our own stop is not a loss", async () => {
    const { supervisor, events } = await running();
    await supervisor.stop();
    await new Promise((r) => setTimeout(r, 200));
    expect(supervisor.state).toBe("stopped");
    expect(events).not.toContain("profile.connection_lost");
  });

  it("a frame that is JSON and no message is ignored", async () => {
    const { supervisor, peer } = await running();
    peer.send("null");
    peer.send("7");
    await new Promise((r) => setTimeout(r, 100));
    expect(supervisor.cdp?.connected).toBe(true);
  });
});
