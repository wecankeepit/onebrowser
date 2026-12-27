/**
 * Card NU9: a gate for one turn, so a program may open web pages and nothing in the person's own home. A program that reads the web opens addresses from this computer, and a page's text
 * can name the router's. The gate is a proxy on 127.0.0.1 with a port and a password of its own, given to the program in its environment and gone with the turn. It looks the name up
 * itself, refuses where any answer is not a public address, and connects to the addresses it has just checked and to no other, so a name can't change in between; a redirect is a new
 * connection and is asked again. It carries `https` as it is (CONNECT) and reads none of it; an address without encryption is refused. It counts, and keeps no address.
 *
 * It holds only a program that sends everything through it, and that is measured for each before it is given one (`heldToWeb`, src/programs/types.ts): Claude Code does, and fails where
 * the gate is gone; OpenCode goes past it to 127.0.0.1, `localhost` and `::1` (both 26 December 2026), so it gets none.
 *
 * Not covered: the home's own address as the internet sees it, which this computer doesn't know, and a program behind a proxy the person needs to reach the internet at all.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import { createServer } from "node:http";
import { BlockList, connect, isIP, type AddressInfo, type Socket } from "node:net";
import { networkInterfaces, type NetworkInterfaceInfo } from "node:os";
import type { Duplex } from "node:stream";

export interface Address {
  address: string;
  family: number;
}

/** What IPv4 holds that is no public address: this computer, homes, carriers and the tailnet (100.64/10), link-local, tests, many at once, reserved. */
const NOT_PUBLIC_4: readonly [string, number][] = [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24],
  ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
];
/** Of IPv6 only 2000::/3 is public: this computer, home (fc00::/7, the tailnet's too), link-local and IPv4 written as IPv6 all lie outside it. These in it carry an IPv4 address or are no place. */
const NOT_PUBLIC_6: readonly [string, number][] = [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]];
/** On a network that has IPv6 alone (some phones' hotspots), a site without IPv6 is reached under this prefix, its IPv4 address in the last 32 bits (RFC 6052). That address is judged. */
const NAT64 = new BlockList();
NAT64.addSubnet("64:ff9b::", 96, "ipv6");
function insideNat64(address: string): string | null {
  if (!NAT64.check(address, "ipv6")) return null;
  // The URL's own spelling is the short one: `64:ff9b::7f00:1`, and `64:ff9b::1` where the upper half is 0.
  const last = new URL(`http://[${address}]`).hostname.slice(1, -1).split("::")[1]!.split(":").map((part) => parseInt(part || "0", 16));
  const [a, b] = last.length === 1 ? [0, last[0]!] : [last[0]!, last[1]!];
  return `${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`;
}
/** At home IPv6 devices have public addresses that begin like this computer's own: a provider gives a home a /56 or smaller piece, seldom a /48. */
const HOME_PREFIX_6 = 48;

/** Whether an address may be connected to: public, and not in a network this computer is itself in. */
export function publicAddress(address: string, interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces()): boolean {
  const family = isIP(address);
  if (family === 0) return false;
  const kind = family === 6 ? "ipv6" : "ipv4";
  const inside = family === 6 ? insideNat64(address) : null;
  if (inside !== null) return publicAddress(inside, interfaces);
  // One family's rules at a time: BlockList takes an IPv4 address for its IPv6 form too, and a rule near `::` would then refuse all of IPv4.
  const no = new BlockList();
  for (const [net, prefix] of family === 6 ? NOT_PUBLIC_6 : NOT_PUBLIC_4) no.addSubnet(net, prefix, kind);
  for (const own of Object.values(interfaces).flatMap((list) => list ?? [])) {
    const prefix = Number(own.cidr?.split("/")[1]);
    if (own.family.toLowerCase() !== kind || !Number.isInteger(prefix)) continue;
    no.addSubnet(own.address.split("%")[0]!, family === 6 ? Math.min(prefix, HOME_PREFIX_6) : prefix, kind);
  }
  if (no.check(address, kind)) return false;
  if (family === 4) return true;
  const yes = new BlockList();
  yes.addSubnet("2000::", 3, "ipv6");
  return yes.check(address, "ipv6");
}

export interface Gate {
  /** What the program is started with, beside its other variables. */
  env: Record<string, string>;
  counts(): { opened: number; refused: number };
  close(): void;
}

export interface GateDeps {
  lookup?: (host: string) => Promise<Address[]>;
  allowed?: (address: string) => boolean;
  /** A test's own server has another. */
  ports?: readonly number[];
}

/** The web's own. A public address answers on others too: mail, remote sign-ins, databases. */
const PORTS = [443, 80] as const;

const CONNECT_MS = 20_000;
const USER = "turn";

/** The variables a proxy is given in, in both spellings programs read; nothing is left to go around it. */
const PROXY_NAMES = ["HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy"] as const;

/** Whether these variables hold a gate of ours and no way around it. */
export const gateIn = (env: Readonly<Record<string, string>>): boolean =>
  PROXY_NAMES.every((name) => /^http:\/\/turn:[0-9a-f]{48}@127\.0\.0\.1:\d+$/.test(env[name] ?? "") && env[name] === env[PROXY_NAMES[0]]) && env["NO_PROXY"] === "" && env["no_proxy"] === "";

/** The variables that send a program to the proxy at `url`, and leave it no address of its own. */
export const proxyEnv = (url: string): Record<string, string> => ({ ...Object.fromEntries(PROXY_NAMES.map((name) => [name, url])), NO_PROXY: "", no_proxy: "" });

export async function openGate(deps: GateDeps = {}): Promise<Gate> {
  const lookup = deps.lookup ?? ((host: string) => dnsLookup(host, { all: true }));
  const allowed = deps.allowed ?? ((address: string) => publicAddress(address));
  const ports: readonly number[] = deps.ports ?? PORTS;
  const password = randomBytes(24).toString("hex");
  const expected = Buffer.from(`Basic ${Buffer.from(`${USER}:${password}`).toString("base64")}`);
  const sockets = new Set<Duplex>();
  let opened = 0;
  let refused = 0;
  const keep = (socket: Duplex): void => {
    sockets.add(socket);
    socket.on("error", () => socket.destroy());
    socket.on("close", () => sockets.delete(socket));
  };
  const knows = (given: string | undefined): boolean => {
    const got = Buffer.from(given ?? "");
    return got.length === expected.length && timingSafeEqual(got, expected);
  };
  /** The addresses of a host, all of them public, or none. */
  const checked = async (host: string): Promise<Address[]> => {
    const family = isIP(host);
    const found = family ? [{ address: host, family }] : await lookup(host).catch(() => []);
    return found.length > 0 && found.every((a) => allowed(a.address)) ? found : [];
  };

  const server = createServer((_request, response) => {
    refused++;
    response.writeHead(403, { connection: "close" }).end("Only https addresses are opened here.");
  });
  server.on("connection", keep);
  server.on("connect", (request, socket: Duplex, head: Buffer) => {
    const say = (status: string, extra = ""): void => {
      refused++;
      socket.end(`HTTP/1.1 ${status}\r\n${extra}connection: close\r\ncontent-length: 0\r\n\r\n`);
    };
    if (!knows(request.headers["proxy-authorization"])) return say("407 Proxy Authentication Required", `proxy-authenticate: Basic realm="onebrowser"\r\n`);
    const at = /^(?:\[([0-9a-f:.]+)\]|([^:[\]/@\s]+)):(\d{1,5})$/i.exec(request.url ?? "");
    const port = Number(at?.[3]);
    if (!at || port < 1 || port > 65_535) return say("400 Bad Request");
    if (!ports.includes(port)) return say("403 Forbidden");
    const host = (at[1] ?? at[2])!;
    void checked(host).then((addresses) => {
      if (addresses.length === 0) return say("403 Forbidden");
      if (socket.destroyed || !server.listening) return;
      // The name isn't looked up again: the connection is given the addresses that were just checked.
      const out: Socket = connect({ host, port, autoSelectFamily: true, lookup: (_host, _options, done) => (done as unknown as (e: null, all: Address[]) => void)(null, addresses) });
      keep(out);
      out.setTimeout(CONNECT_MS, () => out.destroy());
      out.once("connect", () => {
        opened++;
        out.setTimeout(0);
        socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length) out.write(head);
        out.pipe(socket);
        socket.pipe(out);
      });
      out.once("close", () => socket.destroy());
      socket.once("close", () => out.destroy());
    });
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const url = `http://${USER}:${password}@127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    env: proxyEnv(url),
    counts: () => ({ opened, refused }),
    close: () => {
      server.close();
      for (const socket of sockets) socket.destroy();
    },
  };
}
