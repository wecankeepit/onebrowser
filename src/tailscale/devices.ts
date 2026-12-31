/**
 * The person's own devices as Tailscale names them (docs/joining-ceremony.md). Reads `tailscale status` and nothing else; an address, a name or an account goes into no
 * event from here.
 */
import { ARGS, findTailscale, runner, type Run } from "./setup.ts";

/** Read again after so long; requests that come together share one reading. */
const FRESH_MS = 5_000;
export const HOST = /^[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63}){1,5}\.ts\.net$/;

export interface Device {
  /** Tailscale's own lasting id: a device keeps it when it is renamed. */
  id: string;
  /** The full name on the tailnet. */
  host: string;
  self: boolean;
  /** The same person's as this computer, and not a tagged one, which is nobody's. */
  own: boolean;
  on: boolean;
  addresses: string[];
}

interface Peer {
  ID?: unknown;
  DNSName?: unknown;
  UserID?: unknown;
  Online?: unknown;
  Tags?: unknown;
  ShareeNode?: unknown;
  TailscaleIPs?: unknown;
}

export function devicesOf(status: unknown): Device[] {
  const { BackendState, Self, Peer: peers } = (status ?? {}) as { BackendState?: unknown; Self?: Peer; Peer?: Record<string, Peer> | null };
  if (BackendState !== "Running" || !Self) return [];
  const tagged = (peer: Peer): boolean => Array.isArray(peer.Tags) && peer.Tags.length > 0;
  return [Self, ...Object.values(peers ?? {})].flatMap((peer, i) => {
    const host = typeof peer.DNSName === "string" ? peer.DNSName.replace(/\.$/, "").toLowerCase() : "";
    if (typeof peer.ID !== "string" || peer.ID === "") return [];
    const own = typeof peer.UserID === "number" && peer.UserID === Self.UserID && !tagged(peer) && !tagged(Self) && peer.ShareeNode !== true;
    const addresses = Array.isArray(peer.TailscaleIPs) ? peer.TailscaleIPs.filter((ip): ip is string => typeof ip === "string") : [];
    return [{ id: peer.ID, host: HOST.test(host) ? host : "", self: i === 0, own, on: i === 0 || peer.Online === true, addresses }];
  });
}

export class Devices {
  readonly #run: () => Run | null;
  readonly #steady: () => number;
  #read: { at: number; devices: Promise<Device[]> } | null = null;

  constructor({ run, steady }: { run?: () => Run | null; steady?: () => number } = {}) {
    this.#run = run ?? (() => {
      const binary = findTailscale();
      return binary ? runner(binary, 5_000) : null;
    });
    this.#steady = steady ?? (() => performance.now());
  }

  /** Empty where Tailscale isn't there, isn't on, or didn't answer. */
  all(): Promise<Device[]> {
    const now = this.#steady();
    if (!this.#read || now - this.#read.at >= FRESH_MS) {
      this.#read = {
        at: now,
        devices: (async () => {
          const said = await this.#run()?.(ARGS.status);
          try {
            return said?.ok ? devicesOf(JSON.parse(said.stdout)) : [];
          } catch {
            return [];
          }
        })(),
      };
    }
    return this.#read.devices;
  }
  async self(): Promise<Device | null> {
    return (await this.all()).find((device) => device.self) ?? null;
  }
  async at(address: string): Promise<Device | null> {
    const plain = address.trim().replace(/^::ffff:/, "").toLowerCase();
    return (await this.all()).find((device) => device.addresses.some((ip) => ip.toLowerCase() === plain)) ?? null;
  }
}
