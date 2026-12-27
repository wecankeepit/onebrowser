/**
 * Card OL1 (23 December 2026): with the mini off, the owner's own pages must be findable on the living machine. Each node says its own
 * `dashboard_url` in its own heartbeat copy (`dashboardUrl`, beside `standbyUse` and `hermesLastTurnAt`), and each node reads the others' to show
 * a line with the other machines: name, alive or silent since when, and where the same page is there. The address is private: nothing here logs
 * it, and it reaches no one but the owner's own request (`GET /api/nodes`) and the owner's own Firestore.
 */

/** The heartbeat field. */
export const DASHBOARD_BEAT_FIELD = "dashboardUrl";
/** A node is alive when its heartbeat is under this old (the hosted page's rule, 90 s). */
export const NODE_ALIVE_MS = 90_000;
/** How long the other nodes' state is kept before the next read, so a page that polls does not read Firestore each time. */
export const PEER_NODES_KEPT_MS = 30_000;

/** Whether an address names this machine only: nothing another node could use. */
export function isLoopbackUrl(url: URL): boolean {
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return host === "localhost" || host.endsWith(".localhost") || host === "::1" || host === "0.0.0.0" || /^127\.\d+\.\d+\.\d+$/.test(host);
}

/** The longest address said or shown (agreed with bloomwinnow, 23 December 2026). */
export const ADDRESS_MAX = 200;

/**
 * An address as it may be said or shown: an http(s) URL that is not loopback, at most 200 characters, with no user name, password, query or fragment
 * (the address itself never carries access: other pages of the owner's sign-in could read the field); null otherwise.
 */
export function sayableAddress(value: unknown): string | null {
  if (typeof value !== "string" || value.length > ADDRESS_MAX) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.username || url.password || url.search || url.hash || url.href.length > ADDRESS_MAX) return null;
  return (url.protocol === "http:" || url.protocol === "https:") && !isLoopbackUrl(url) ? url.href : null;
}

/** The origin of an address that may be shown (`sayableAddress`), for a link to a page there; null otherwise. */
export function samePageOrigin(address: unknown): string | null {
  const said = sayableAddress(address);
  return said === null ? null : new URL(said).origin;
}

/** The heartbeat's field for this node's own address: nothing unless `daemon.share_dashboard_url` is true, nor where the config's address is loopback. */
export function dashboardField(daemon: { dashboard_url: string; share_dashboard_url?: boolean | undefined }): Record<string, string> {
  const said = daemon.share_dashboard_url === true ? sayableAddress(daemon.dashboard_url) : null;
  return said === null ? {} : { [DASHBOARD_BEAT_FIELD]: said };
}

/** One other node as the line shows it. `url` is the node's dashboard address, for the owner's request only. */
export interface PeerNode {
  node: string;
  /** True when the heartbeat is under 90 s old; null when it could not be read now. */
  alive: boolean | null;
  /** The heartbeat's `lastSeen`, ISO; null when there is no heartbeat or it said none. */
  lastSeen: string | null;
  url: string | null;
}

export interface PeerNodesDeps {
  peers: () => readonly string[];
  heartbeat: (node: string) => Promise<Record<string, unknown> | null>;
  now?: () => number;
}

export class PeerNodes {
  readonly #deps: PeerNodesDeps;
  #kept: { at: number; list: PeerNode[] } | null = null;
  #reading: Promise<PeerNode[]> | null = null;

  constructor(deps: PeerNodesDeps) {
    this.#deps = deps;
  }

  /** The other nodes, in the order the config names them; kept 30 s; asks that overlap share one read. */
  async list(): Promise<PeerNode[]> {
    const now = (this.#deps.now ?? Date.now)();
    if (this.#kept && now - this.#kept.at < PEER_NODES_KEPT_MS) return this.#kept.list;
    this.#reading ??= this.#read(now).finally(() => {
      this.#reading = null;
    });
    return this.#reading;
  }

  async #read(now: number): Promise<PeerNode[]> {
    const list: PeerNode[] = [];
    for (const node of this.#deps.peers()) {
      let heartbeat: Record<string, unknown> | null;
      try {
        heartbeat = await this.#deps.heartbeat(node);
      } catch {
        list.push({ node, alive: null, lastSeen: null, url: null });
        continue;
      }
      const said = heartbeat?.["lastSeen"];
      const seen = typeof said === "string" || said instanceof Date ? new Date(said).getTime() : Number.NaN;
      const known = Number.isFinite(seen);
      list.push({
        node,
        alive: known ? now - seen < NODE_ALIVE_MS : false,
        lastSeen: known ? new Date(seen).toISOString() : null,
        url: sayableAddress(heartbeat?.[DASHBOARD_BEAT_FIELD]),
      });
    }
    this.#kept = { at: now, list };
    return list;
  }
}
