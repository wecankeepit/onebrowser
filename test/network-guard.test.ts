/**
 * Card SG2: under test no request leaves the machine (test/network-guard.ts). Nothing here reaches a real host: every refusal happens before any lookup or connection, and what is allowed is
 * served by a server of the test's own on loopback.
 */
import { createServer, get, type Server } from "node:http";
import dns from "node:dns";
import net from "node:net";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { callerLine, connectPort, connectTarget, isLoopbackHost, isReservedName, LIVE_DAEMON_PORT, refusal } from "./network-guard.ts";

const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

const listen = (): Promise<number> =>
  new Promise((resolve) => {
    const server = createServer((_req, res) => res.end("here"));
    servers.push(server);
    server.listen(0, "127.0.0.1", () => resolve((server.address() as net.AddressInfo).port));
  });

describe("what counts as this machine", () => {
  it("is loopback names and addresses only", () => {
    for (const h of ["localhost", "LOCALHOST", "foo.localhost", "127.0.0.1", "127.255.0.9", "::1", "[::1]", "::ffff:127.0.0.1", "0.0.0.0"]) expect(isLoopbackHost(h), h).toBe(true);
    for (const h of ["api.github.com", "example.com", "93.184.216.34", "192.168.1.5", "10.0.0.5", "100.64.0.1", "128.0.0.1", "127.0.0.1.example.com", "localhost.example.com", "2001:db8::1", ""]) expect(isLoopbackHost(h), h).toBe(false);
  });
  it("reads the arguments of connect in each of its forms", () => {
    expect(connectTarget([{ host: "a.example", port: 80 }])).toEqual({ local: false, host: "a.example" });
    expect(connectTarget([[{ host: "a.example", port: 80 }, () => undefined]])).toEqual({ local: false, host: "a.example" });
    expect(connectTarget([{ port: 80 }])).toEqual({ local: false, host: undefined });
    expect(connectTarget([{ path: "/tmp/x.sock" }])).toEqual({ local: true });
    expect(connectTarget(["/tmp/x.sock"])).toEqual({ local: true });
    expect(connectTarget([8080, "a.example"])).toEqual({ local: false, host: "a.example" });
    expect(connectTarget([8080])).toEqual({ local: false, host: undefined });
  });
});

describe("a test cannot send a request out (card SG2)", () => {
  it("serves loopback: fetch and http to a server of the test's own work", async () => {
    const port = await listen();
    expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe("here");
    expect(await (await fetch(`http://localhost:${port}/`)).text()).toBe("here");
    const body = await new Promise<string>((resolve, reject) =>
      get({ host: "127.0.0.1", port }, (res) => {
        let text = "";
        res.on("data", (c) => (text += c));
        res.on("end", () => resolve(text));
      }).on("error", reject),
    );
    expect(body).toBe("here");
  });

  it("refuses a fetch to a real host, naming the rule, before any lookup", async () => {
    const error = await fetch("https://api.github.com/repos/NousResearch/hermes-agent/releases/latest").catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    const cause = (error as Error & { cause?: Error }).cause;
    expect(cause?.message ?? (error as Error).message).toContain("card SG2");
    expect(cause?.message ?? "").toContain("api.github.com");
  });

  it("refuses http.get, a raw socket and a literal address on the network", async () => {
    const refused = (start: () => net.Socket | { on: (e: string, f: (x: Error) => void) => unknown }): Promise<Error> =>
      new Promise((resolve) => {
        (start() as { on: (e: string, f: (x: Error) => void) => unknown }).on("error", resolve);
      });
    expect((await refused(() => get({ host: "example.com", port: 80 }) as unknown as net.Socket)).message).toContain("example.com");
    expect((await refused(() => net.connect({ host: "93.184.216.34", port: 443 }))).message).toContain("93.184.216.34");
    expect((await refused(() => net.connect(80, "192.168.1.5"))).message).toContain("192.168.1.5");
    const error = await refused(() => net.connect({ host: "api.github.com", port: 443 }));
    expect(error).toMatchObject({ code: "ESG2_NETWORK_REFUSED" });
    expect(error.message).toBe(refusal("api.github.com"));
  });

  it("lets a Unix socket path through (it is on this machine): the failure is its own, not the rule's", async () => {
    const error = await new Promise<Error>((resolve) => net.connect({ path: "/nonexistent/sg2.sock" }).on("error", resolve));
    expect((error as NodeJS.ErrnoException).code).toBe("ENOENT");
  });
});

describe("a reserved name (RFC 6761) may be made to resolve to this machine, and to nothing else", () => {
  it("knows them", () => {
    for (const h of ["cloud.invalid", "x.test", "a.b.example", "foo.invalid."]) expect(isReservedName(h), h).toBe(true);
    for (const h of ["example.com", "example.org", "api.github.com", "invalid.com", "test.com"]) expect(isReservedName(h), h).toBe(false);
  });
  it("lets a connection by such a name go on only where its lookup answers loopback", async () => {
    const port = await listen();
    const answers = (address: string) => (_host: string, options: { all?: boolean }, done: (e: Error | null, a: unknown, f?: number) => void) => (options.all ? done(null, [{ address, family: 4 }]) : done(null, address, 4));
    const ok = await new Promise<string>((resolve, reject) => {
      const socket = net.connect({ host: "mine.invalid", port, lookup: answers("127.0.0.1") as never }, () => {
        socket.destroy();
        resolve("connected");
      });
      socket.on("error", reject);
    });
    expect(ok).toBe("connected");
    const error = await new Promise<Error>((resolve) => net.connect({ host: "mine.invalid", port, lookup: answers("93.184.216.34") as never }).on("error", resolve));
    expect(error).toMatchObject({ code: "ESG2_NETWORK_REFUSED" });
    expect(error.message).toContain("93.184.216.34");
  });

  const answers = (address: string) => (_host: string, options: { all?: boolean }, done: (e: Error | null, a: unknown, f?: number) => void) => (options.all ? done(null, [{ address, family: 4 }]) : done(null, address, 4));
  it("checks the lookup of `localhost` too where a connect brings its own: a name that answers another host is refused", async () => {
    const error = await new Promise<Error>((resolve) => net.connect({ host: "localhost", port: 9, lookup: answers("93.184.216.34") as never }).on("error", resolve));
    expect(error).toMatchObject({ code: "ESG2_NETWORK_REFUSED" });
    expect(error.message).toContain("93.184.216.34");
  });
  it("checks the lookup of a connect given as (port, host): a reserved name that the system's lookup sends elsewhere is refused", async () => {
    const real = dns.lookup;
    (dns as { lookup: unknown }).lookup = answers("93.184.216.34");
    try {
      const error = await new Promise<Error>((resolve) => net.connect(9, "elsewhere.invalid").on("error", resolve));
      expect(error).toMatchObject({ code: "ESG2_NETWORK_REFUSED" });
      expect(error.message).toContain("93.184.216.34");
    } finally {
      (dns as { lookup: unknown }).lookup = real;
    }
  });
  it("lets `localhost` connect on its own lookup as before", async () => {
    const port = await listen();
    const socket = net.connect(port, "localhost");
    await new Promise<void>((resolve, reject) => socket.on("connect", resolve).on("error", reject));
    socket.destroy();
  });
});

describe("a node the test starts loads the guard too (scriptEnv)", () => {
  it("gives a child's environment the import, and a child that tries a real host is refused by the rule's own words", async () => {
    const { scriptEnv } = await import("./script-env.ts");
    const env = scriptEnv();
    expect(env["NODE_OPTIONS"]).toMatch(/^--import file:\/\/.*\/test\/network-guard\.ts$/);
    const dir = mkdtempSync(join(tmpdir(), "sg2-child-"));
    try {
      const script = join(dir, "reach.mjs");
      writeFileSync(script, 'import net from "node:net";\nnet.connect({ host: "api.github.com", port: 443 }).on("error", (e) => { console.log(e.code); process.exit(0); });\n');
      const run = spawnSync(process.execPath, [script], { env, encoding: "utf8", timeout: 20_000 });
      expect(run.stdout.trim()).toBe("ESG2_NETWORK_REFUSED");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the live daemon's port is refused under test, naming the test and the caller's line (card SG2, third reading)", () => {
  it("reads the port in each form of connect, and the caller's line from a stack", () => {
    expect(connectPort([{ port: 7700, host: "127.0.0.1" }])).toBe(7700);
    expect(connectPort([[{ port: "7700" }, () => undefined]])).toBe(7700);
    expect(connectPort([7700, "localhost"])).toBe(7700);
    expect(connectPort([{ path: "/tmp/x" }])).toBeNull();
    expect(callerLine("Error\n    at Socket.connect (/r/test/network-guard.ts:1:1)\n    at connect (node:net:1:1)\n    at /r/test/foo.test.ts:12:5")).toBe("/r/test/foo.test.ts:12:5");
    expect(callerLine("Error\n    at x (node:net:1:1)")).toBe("(not known)");
  });
  it("refuses a connect to 7700 on loopback by address and by name, with the test's file and name and the line of the caller, and no real daemon is reached", async () => {
    for (const start of [() => net.connect({ port: LIVE_DAEMON_PORT, host: "127.0.0.1" }), () => net.connect(LIVE_DAEMON_PORT, "localhost"), () => net.connect(LIVE_DAEMON_PORT)]) {
      const error = await new Promise<Error>((resolve) => start().on("error", resolve));
      expect(error).toMatchObject({ code: "ESG2_LIVE_DAEMON_REFUSED" });
      expect(error.message).toContain("network-guard.test.ts");
      expect(error.message).toContain("tried to connect to port 7700");
      expect(error.message).toMatch(/made at \/.*network-guard\.test\.ts:\d+:\d+/);
    }
  });
  it("leaves another loopback port, and a made-up config that only says `port: 7700`, alone", async () => {
    const port = await listen();
    expect(port).not.toBe(LIVE_DAEMON_PORT);
    expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe("here");
    expect(JSON.stringify({ port: 7700 })).toContain("7700");
  });
});
