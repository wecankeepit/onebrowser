/**
 * Card NU9: the gate of one Ask turn. It is asked here by a plain socket, and its only targets are servers this file opens on 127.0.0.1; names are answered by a stand-in. The turn at the
 * end runs a script of this file's own in the place of Claude Code.
 */
import { existsSync, chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer, type AddressInfo, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { claudeAdapter } from "../src/programs/claude-code.ts";
import { gateIn, openGate, publicAddress, type Gate, type GateDeps } from "../src/programs/gate.ts";
import { ProgramService } from "../src/programs/service.ts";
import { Store } from "../src/store/index.ts";

/** Linux has `/bin/true`; macOS only `/usr/bin/true`. */
const TRUE = existsSync("/bin/true") ? "/bin/true" : "/usr/bin/true";

const open: (() => void)[] = [];
afterEach(() => { for (const close of open.splice(0)) close(); });
const gateOf = async (deps?: GateDeps): Promise<Gate> => { const gate = await openGate(deps); open.push(gate.close); return gate; };

/** A server that says "bait" and counts who came. */
async function bait(): Promise<{ port: number; came: () => number; server: Server }> {
  let came = 0;
  const server = createServer((socket) => { came++; socket.on("error", () => undefined); socket.end("bait"); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  open.push(() => server.close());
  return { port: (server.address() as AddressInfo).port, came: () => came, server };
}
/** What the gate answers to one request head, to the end of the connection. */
function say(gate: Gate, head: string, password = true): Promise<string> {
  const url = new URL(gate.env["HTTPS_PROXY"]!);
  const auth = password ? `Proxy-Authorization: Basic ${Buffer.from(`${url.username}:${url.password}`).toString("base64")}\r\n` : "";
  return new Promise((resolve) => {
    let got = "";
    const socket = connect(Number(url.port), "127.0.0.1", () => socket.write(`${head}\r\nHost: x\r\n${auth}\r\n`));
    socket.on("data", (d) => (got += String(d)));
    socket.on("error", () => resolve(got || "no gate"));
    socket.on("close", () => resolve(got));
  });
}
const tunnel = (gate: Gate, to: string, password = true) => say(gate, `CONNECT ${to} HTTP/1.1`, password);

describe("a public address", () => {
  const home = { lo: [{ address: "127.0.0.1", family: "IPv4", cidr: "127.0.0.1/8" }, { address: "::1", family: "IPv6", cidr: "::1/128" }], ts0: [{ address: "fd7a:115c:a1e0::5", family: "IPv6", cidr: "fd7a:115c:a1e0::5/128" }, { address: "fe80::5%ts0", family: "IPv6", cidr: "fe80::5/64" }], eth0: [{ address: "192.0.55.7", family: "IPv4", cidr: "192.0.55.7/24" }, { address: "2600:1700:1234:5610::7", family: "IPv6", cidr: "2600:1700:1234:5610::7/64" }] } as never;

  it("is not this computer's, a home's, link-local, the tailnet's or reserved, in IPv4 or IPv6", () => {
    for (const no of ["127.0.0.1", "127.8.8.8", "0.0.0.0", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "100.127.255.254", "192.0.0.8", "224.0.0.251", "255.255.255.255",
      "::1", "::", "fe80::1", "fc00::1", "fd7a:115c:a1e0::1", "ff02::1", "::ffff:127.0.0.1", "::ffff:8.8.8.8", "::127.0.0.1", "2002:7f00:1::1", "2001:0:1::1", "2001:db8::1", "not an address", ""]) {
      expect(publicAddress(no, {}), no).toBe(false);
    }
    for (const yes of ["1.1.1.1", "8.8.8.8", "172.32.0.1", "100.128.0.1", "2606:4700:4700::1111", "2001:4860:4860::8888"]) expect(publicAddress(yes, home), yes).toBe(true);
  });

  it("under the prefix that carries IPv4 on a network of IPv6 alone, is what the IPv4 address in it is", () => {
    for (const yes of ["64:ff9b::101:101", "64:ff9b::1.1.1.1", "0064:ff9b:0:0:0:0:0808:0808", "64:ff9b::808:0"]) expect(publicAddress(yes, home), yes).toBe(true);
    // This computer, homes, the tailnet, this home's own network, nowhere; and the prefix's local-use neighbour.
    for (const no of ["64:ff9b::7f00:1", "64:ff9b::192.168.1.1", "64:ff9b::a00:1", "64:ff9b::6440:1", "64:ff9b::c000:37c8", "64:ff9b::", "64:ff9b::1", "64:ff9b:1::101:101", "64:ff9b::1:0:101:101"]) expect(publicAddress(no, home), no).toBe(false);
  });

  it("is found on this very computer, whatever its interfaces", () => {
    for (const yes of ["1.1.1.1", "160.79.104.10", "2606:4700:4700::1111"]) expect(publicAddress(yes), yes).toBe(true);
  });

  it("is not in a network this computer is in, though the world could reach it", () => {
    expect(publicAddress("192.0.55.200", home)).toBe(false);
    expect(publicAddress("2600:1700:1234:5610::1", home)).toBe(false);
    // Another room of the same home, in the next /64.
    expect(publicAddress("2600:1700:1234:5611::1", home)).toBe(false);
    expect(publicAddress("2600:1700:1235::1", home)).toBe(true);
  });
});

describe("the gate", () => {
  it("refuses this computer in every spelling, and the server is never reached", async () => {
    const target = await bait();
    const gate = await gateOf();
    for (const host of ["127.0.0.1", "[::1]", "[::ffff:127.0.0.1]", "localhost", "2130706433", "0x7f.1", "127.1"]) expect(await tunnel(gate, `${host}:${target.port}`), host).toMatch(/^HTTP\/1\.1 403 /);
    expect(target.came()).toBe(0);
    expect(gate.counts()).toEqual({ opened: 0, refused: 7 });
  });

  it("refuses a name if any of its addresses is private, or it has none", async () => {
    const gate = await gateOf({ lookup: async (host) => (host === "none.example" ? Promise.reject(new Error("ENOTFOUND")) : [{ address: "1.1.1.1", family: 4 }, { address: "192.168.1.1", family: 4 }]) });
    expect(await tunnel(gate, "mixed.example:443")).toContain("403");
    expect(await tunnel(gate, "none.example:443")).toContain("403");
  });

  it("opens the web's two ports and no other, on a public address too", async () => {
    const target = await bait();
    let asked = 0;
    const gate = await gateOf({ lookup: async () => (asked++, []), allowed: () => true });
    for (const port of [22, 25, 8080, 8443, target.port]) expect(await tunnel(gate, `127.0.0.1:${port}`), String(port)).toMatch(/^HTTP\/1\.1 403 /);
    expect([target.came(), asked]).toEqual([0, 0]);
    for (const port of [80, 443]) await tunnel(gate, `site.example:${port}`);
    expect(asked).toBe(2);
  });

  it("connects to the address it checked, looking the name up once", async () => {
    const target = await bait();
    let looked = 0;
    // A name that leads nowhere by itself: only the checked address can have reached the server.
    const gate = await gateOf({ lookup: async () => (looked++, [{ address: "127.0.0.1", family: 4 }]), allowed: () => true, ports: [target.port] });
    expect(await tunnel(gate, `site.invalid:${target.port}`)).toBe("HTTP/1.1 200 Connection Established\r\n\r\nbait");
    expect(looked).toBe(1);
    expect(gate.counts()).toEqual({ opened: 1, refused: 0 });
  });

  it("opens nothing without its password, without encryption, or for a line it can't read", async () => {
    const target = await bait();
    const gate = await gateOf({ allowed: () => true });
    expect(await tunnel(gate, `127.0.0.1:${target.port}`, false)).toMatch(/^HTTP\/1\.1 407 /);
    expect(await say(gate, `GET http://127.0.0.1:${target.port}/ HTTP/1.1`)).toMatch(/^HTTP\/1\.1 403 /);
    for (const wrong of ["127.0.0.1", "127.0.0.1:0", "127.0.0.1:99999", `u@127.0.0.1:${target.port}`]) expect(await tunnel(gate, wrong), wrong).toMatch(/^HTTP\/1\.1 400 /);
    expect(target.came()).toBe(0);
  });

  it("is gone when closed, with what it carried", async () => {
    const quiet = createServer((socket) => socket.on("error", () => undefined));
    await new Promise<void>((resolve) => quiet.listen(0, "127.0.0.1", resolve));
    open.push(() => quiet.close());
    const gate = await gateOf({ allowed: () => true, ports: [(quiet.address() as AddressInfo).port] });
    const held = tunnel(gate, `127.0.0.1:${(quiet.address() as AddressInfo).port}`);
    await expect.poll(() => gate.counts().opened).toBe(1);
    gate.close();
    expect(await held).toContain("200");
    expect(await tunnel(gate, "1.1.1.1:443")).toBe("no gate");
  });
});

it("an Ask turn of Claude Code has a gate of its own, which is gone after it; so has one that names web fetch and no shell; another has none", async () => {
  const root = mkdtempSync(join(tmpdir(), "nu9-"));
  open.push(() => rmSync(root, { recursive: true, force: true }));
  const program = join(root, "claude");
  writeFileSync(program, `#!${process.execPath}\nconst fs = require("node:fs"); const names = ["HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy", "NO_PROXY", "no_proxy"];\nfs.appendFileSync(${JSON.stringify(join(root, "seen"))}, JSON.stringify(Object.fromEntries(names.filter((n) => n in process.env).map((n) => [n, process.env[n]]))) + "\\n");\nprocess.exit(3);\n`);
  chmodSync(program, 0o755);
  const events: string[] = [];
  const config = parseConfig(`version: 1\nnode: desk\nprograms:\n  enabled: true\n  surfaces: { claude-code: { enabled: true, binary: ${program} } }\n`).programs;
  const service = new ProgramService({ config: () => config, store: new Store(":memory:"), root: join(root, "work"), env: () => ({ PATH: process.env["PATH"], HOME: root, NO_PROXY: "*" }), home: root, record: (e) => events.push(`${e.type} ${e.msg}`) });
  const turn = (id: string, more: object) => service.turn({ requestId: id, surface: "claude-code", tools: ["web search", "web fetch"], permission: "bypassPermissions", input: [{ role: "user", content: "x" }], files: [], deadlineMs: Date.now() + 10_000, ...more });
  await turn("ask-1", { webOnly: {} });
  await turn("ask-2", { webOnly: {} });
  await turn("named", {});
  await turn("other", { tools: ["web fetch", "shell"] });
  const seen = readFileSync(join(root, "seen"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as Record<string, string>);
  // The last four starts are the turns; a look at the program's version may come before them.
  const [first, second, named, other] = seen.slice(-4) as [Record<string, string>, Record<string, string>, Record<string, string>, Record<string, string>];
  expect(gateIn(named)).toBe(true);
  expect(gateIn(first)).toBe(true);
  expect(gateIn(second)).toBe(true);
  expect(second["HTTPS_PROXY"]).not.toBe(first["HTTPS_PROXY"]);
  expect(other).toEqual({});
  expect(await tunnel({ env: second } as unknown as Gate, "1.1.1.1:443")).toBe("no gate");
  expect(events.filter((e) => e.startsWith("program.gate"))).toHaveLength(3);
  expect(events.join("\n")).not.toContain(new URL(first["HTTPS_PROXY"]!).password);
  await service.close();
});

it("the gate goes with web fetch and the tools that start nothing, and with no other", () => {
  const gated = (...tools: string[]) => claudeAdapter.gateFor!({ tools });
  expect(gated("web fetch")).toBe(true);
  expect(gated("web search", "web fetch", "file reads", "file edits")).toBe(true);
  // No list is every tool, the shell among them; monitors run commands; a server of tools would be started with the gate's variables.
  for (const tools of [[], ["none"], ["web search"], ["web fetch", "shell"], ["web fetch", "monitors"], ["web fetch", "workflows"], ["web fetch", "mcp:x"]]) expect(gated(...tools), tools.join()).toBe(false);
});

it("a turn that can't be started, or whose end can't be written down, leaves no gate behind", async () => {
  const root = mkdtempSync(join(tmpdir(), "nu9-"));
  open.push(() => rmSync(root, { recursive: true, force: true }));
  const config = parseConfig(`version: 1\nnode: desk\nprograms:\n  enabled: true\n  surfaces: { claude-code: { enabled: true, binary: ${TRUE} } }\n`).programs;
  const store = new Store(":memory:");
  const gates: Record<string, string>[] = [];
  const service = new ProgramService({ config: () => config, store, root: join(root, "work"), env: () => ({ PATH: "/usr/bin", HOME: root }), home: root, record: () => undefined,
    spawn: ((_file: string, _args: string[], options: { env: Record<string, string> }) => { if (options.env["HTTPS_PROXY"]) gates.push(options.env); throw new Error("spawn E2BIG"); }) as never });
  const turn = (id: string) => service.turn({ requestId: id, surface: "claude-code", tools: ["web search", "web fetch"], permission: "bypassPermissions", input: [{ role: "user", content: "x" }], files: [], deadlineMs: Date.now() + 10_000, webOnly: {} });
  await turn("ask-1");
  store.finishProgramTurn = () => { throw new Error("database is locked"); };
  await turn("ask-2").catch(() => undefined);
  expect(gates).toHaveLength(2);
  for (const env of gates) expect(await tunnel({ env } as unknown as Gate, "1.1.1.1:443")).toBe("no gate");
  await service.close();
});
