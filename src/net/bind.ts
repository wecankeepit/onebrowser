/**
 * Resolving `daemon.bind` to an address the daemon will actually listen on.
 *
 * The daemon binds to the tailnet address and to loopback, never to 0.0.0.0.
 * Tailscale is not installed on this host yet (plan milestone M7), so
 * `bind: tailscale` is expected to fail here, and it should fail by saying so
 * rather than by listening somewhere unintended.
 */
import { networkInterfaces } from "node:os";

/** Tailscale hands out addresses from the 100.64.0.0/10 carrier-grade NAT range. */
const TAILNET_PREFIX = { first: 100 << 24, mask: 0xffc00000, network: (100 << 24) | (64 << 16) };

export class BindError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BindError";
  }
}

function ipv4ToInt(address: string): number | null {
  const parts = address.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    value = (value << 8) | n;
  }
  return value >>> 0;
}

export function isTailnetAddress(address: string): boolean {
  const value = ipv4ToInt(address);
  if (value === null) return false;
  return (value & TAILNET_PREFIX.mask) >>> 0 === TAILNET_PREFIX.network >>> 0;
}

export interface LocalAddress {
  address: string;
  iface: string;
  family: "IPv4" | "IPv6";
  internal: boolean;
}

export function localAddresses(): LocalAddress[] {
  const out: LocalAddress[] = [];
  for (const [iface, entries] of Object.entries(networkInterfaces())) {
    for (const entry of entries ?? []) {
      out.push({
        address: entry.address,
        iface,
        family: entry.family as "IPv4" | "IPv6",
        internal: entry.internal,
      });
    }
  }
  return out;
}

export function findTailnetAddress(): LocalAddress | null {
  return localAddresses().find((a) => a.family === "IPv4" && isTailnetAddress(a.address)) ?? null;
}

export interface ResolvedBind {
  /** The externally reachable address the dashboard and other machines use. */
  address: string;
  /** Every address the HTTP server listens on: the bind address plus loopback. */
  hosts: string[];
  source: "tailscale" | "explicit";
}

/**
 * Turn the configured `bind` value into concrete listen addresses, or throw a
 * BindError that says exactly what to do about it.
 */
export function resolveBind(bind: string, configFile?: string): ResolvedBind {
  const where = configFile ? ` in ${configFile}` : "";

  if (bind === "tailscale") {
    const found = findTailnetAddress();
    if (!found) {
      throw new BindError(
        [
          'daemon.bind is "tailscale" but this host has no address in the tailnet range 100.64.0.0/10.',
          "Tailscale is not part of onebrowser until milestone M7; until then set",
          `daemon.bind${where} to an explicit IP address, for example the LAN address of this machine.`,
          `Addresses currently available: ${
            localAddresses()
              .filter((a) => a.family === "IPv4" && !a.internal)
              .map((a) => `${a.address} (${a.iface})`)
              .join(", ") || "none besides loopback"
          }.`,
        ].join(" "),
      );
    }
    return { address: found.address, hosts: unique([found.address, "127.0.0.1"]), source: "tailscale" };
  }

  const owned = localAddresses().some((a) => a.address === bind);
  if (!owned) {
    throw new BindError(
      `daemon.bind is ${bind}, which is not an address on this host. Available: ${localAddresses()
        .filter((a) => a.family === "IPv4")
        .map((a) => `${a.address} (${a.iface})`)
        .join(", ")}.`,
    );
  }

  return { address: bind, hosts: unique([bind, "127.0.0.1"]), source: "explicit" };
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}
