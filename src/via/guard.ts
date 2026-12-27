/**
 * What `/via/` refuses to fetch, plan section 14 (M11).
 *
 * A via page is fetched by Chrome on the mini, and the mini sits inside the
 * owner's home network and on their tailnet. Without this, `/via/` is a
 * hole through both: anyone who can reach the daemon could ask it to fetch
 * `http://192.168.1.1/`, or `http://100.x.y.z:7700/api/...` — the daemon
 * itself, with the owner's token already attached by the browser.
 *
 * So this is a deny list of address *shapes* rather than of hosts, checked
 * before any navigation. It is deliberately blunt: a via proxy that occasionally
 * refuses a legitimate public address is a nuisance, and one that occasionally
 * reaches a router is a different kind of thing entirely.
 *
 * DNS is not resolved here. A name that resolves to a private address is not
 * caught by this, and that is a known gap — see `docs/operations.md`. Chrome
 * does the resolving, and the daemon does not want to do it twice and race
 * itself. What this stops is the direct, obvious, and by far the most likely
 * version.
 */
import { isIP } from "node:net";

export type ViaRefusal =
  | "scheme"
  | "loopback"
  | "link_local"
  | "private"
  | "cgnat"
  | "local_name"
  | "daemon"
  | "unusable";

export interface ViaTarget {
  url: URL;
}

const REASONS: Record<ViaRefusal, string> = {
  scheme: "only http and https can be fetched",
  loopback: "That address is this computer itself.",
  link_local: "link-local addresses are not somewhere to browse",
  private: "That address is inside your home network.",
  cgnat: "100.64/10 is the tailnet",
  local_name: ".local and .localhost names are on this machine or this network",
  daemon: "that is this daemon",
  unusable: "that is not a URL this can fetch",
};

export function refusalReason(refusal: ViaRefusal): string {
  return REASONS[refusal];
}

/**
 * Every shape of address this refuses, or null when it will fetch it.
 *
 * `allowHosts` exempts named hosts and nothing else — not a class, not a range.
 * It exists because the end-to-end test serves its fixture from a
 * `*.localhost` name, which is precisely what this refuses, and a test that
 * turned the guard off would be testing a daemon nobody runs. **No route passes
 * it**, and `test/server.test.ts` pins that `/via/` still refuses `.localhost`
 * through the real handler.
 */
export function refuse(
  raw: string,
  /**
   * Every name and address this daemon answers on: its bind address, and its
   * public origin's host when `tailscale serve` is in front. All of them are
   * refused as via targets — asking the proxy to fetch itself is a loop at
   * best, and at worst it is asking it to fetch `/api` with the reader's own
   * cookie already attached.
   */
  daemonAddress?: string | readonly string[],
  allowHosts?: readonly string[],
): ViaRefusal | null {
  const selves = (typeof daemonAddress === "string" ? [daemonAddress] : (daemonAddress ?? []))
    .map((a) => {
      // A whole origin, or a bare host; both should refuse.
      try {
        return new URL(a).hostname.toLowerCase();
      } catch {
        return a.toLowerCase();
      }
    })
    .filter(Boolean);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "unusable";
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") return "scheme";

  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return "unusable";
  if (allowHosts?.includes(host)) return null;

  // Names first: a name never reaches the numeric checks below.
  if (host === "localhost" || host.endsWith(".localhost")) return "local_name";
  if (host === "local" || host.endsWith(".local")) return "local_name";

  const version = isIP(host);
  if (selves.includes(host)) return "daemon";
  if (version === 0) return null;

  if (version === 6) return refuseIpv6(host);
  return refuseIpv4(host);
}

/**
 * The same classes, applied to an address Chrome has already resolved.
 *
 * `refuse` checks the URL before anything is fetched, which catches the direct
 * form and cannot catch a public name pointing at a private address — the gap
 * documented since this was built. This closes it from the other end: once the
 * response is in, the connection's real address is known and costs no second
 * lookup and no race, because Chrome did the resolving.
 */
export function refuseAddress(ip: string): ViaRefusal | null {
  const bare = ip.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!bare) return null;
  const version = isIP(bare);
  if (version === 6) return refuseIpv6(bare);
  if (version === 4) return refuseIpv4(bare);
  return null;
}

function refuseIpv4(host: string): ViaRefusal | null {
  const parts = host.split(".").map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return "unusable";
  }
  const [a, b, c] = parts as [number, number, number, number];

  if (a === 127 || a === 0) return "loopback";
  if (a === 169 && b === 254) return "link_local";
  if (a === 10) return "private";
  if (a === 172 && b >= 16 && b <= 31) return "private";
  if (a === 192 && b === 168) return "private";
  // 100.64.0.0/10 — carrier-grade NAT, and what Tailscale hands out.
  if (a === 100 && b >= 64 && b <= 127) return "cgnat";
  /**
   * 192.0.0.0/24 (IETF protocol assignments) and 192.0.2.0/24 (TEST-NET-1):
   * not routable on the public internet, so nothing legitimate is here.
   *
   * Only those two. This read `b === 0` until 5 October 2026 and so claimed
   * all of 192.0.0.0/16, most of which is ordinary public space: Automattic's
   * 192.0.64.0/18 among it, where longreads.com resolves (192.0.79.32/33). The
   * front page's capture of Longreads was refused as "inside the owner's
   * home network" by the check on the address Chrome connected to.
   */
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return "private";
  if (a >= 224) return "private";
  return null;
}

function refuseIpv6(host: string): ViaRefusal | null {
  const lower = host.toLowerCase();
  if (lower === "::1" || lower === "::") return "loopback";
  // fe80::/10 link-local, fc00::/7 unique local.
  if (/^fe[89ab]/.test(lower)) return "link_local";
  if (/^f[cd]/.test(lower)) return "private";
  /**
   * An IPv4 address wearing a hat. Both spellings, because `URL` normalises
   * `::ffff:127.0.0.1` to `::ffff:7f00:1` and a test written only against the
   * readable form would have let loopback through.
   */
  const dotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (dotted) return refuseIpv4(dotted[1]!);

  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
  if (hex) {
    const high = Number.parseInt(hex[1]!, 16);
    const low = Number.parseInt(hex[2]!, 16);
    return refuseIpv4(
      [(high >> 8) & 255, high & 255, (low >> 8) & 255, low & 255].join("."),
    );
  }
  return null;
}
