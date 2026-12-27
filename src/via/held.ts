/**
 * Card VL1 (24 December 2026): a story tapped on the machine that does not hold its site.
 *
 * With two machines, one of them holds each site's profile, and only that one opens the site for a tap. The other used to answer a bare 503
 * with "the next slot for … is at …". This is the page instead: which machine reads the site now, that nothing was opened, and one link to
 * the same story at that machine's own page. The reader follows it or not: nothing here redirects, and nothing opens the site.
 *
 * The other machine's address comes from its own heartbeat (card OL1, `daemon.share_dashboard_url`) and is private: it is only ever the href
 * of that link, given to a reader this machine has recognised, and is in no event, no log line and none of the words.
 */
import { samePageOrigin, type PeerNode, type PeerNodes } from "../holds/peer-nodes.ts";

/** How long the page waits for the other machines' heartbeats before it is served without a link. */
export const PEER_LOOK_MS = 3_000;

const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The holder as its heartbeat tells of it; null where it is not among the peers, or could not be read in time. */
export async function peerNamed(peers: Pick<PeerNodes, "list"> | undefined, node: string, waitMs = PEER_LOOK_MS): Promise<PeerNode | null> {
  if (!peers) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), waitMs);
  });
  try {
    const list = await Promise.race([peers.list(), late]);
    return list?.find((peer) => peer.node === node) ?? null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The same story at the other machine: its origin, the same via path, and only the address and the view asked for (nothing else a request
 * may have carried). Null unless that machine is alive and says an address that may be shown.
 */
export function storyThere(peer: PeerNode | null, profileHint: string | undefined, target: string, view: string | undefined): string | null {
  if (!peer || peer.alive !== true) return null;
  const origin = samePageOrigin(peer.url);
  if (origin === null) return null;
  const there = new URL(profileHint ? `/via/${encodeURIComponent(profileHint)}` : "/via", origin);
  there.searchParams.set("url", target);
  if (view === "reader" || view === "bitsin") there.searchParams.set("view", view);
  return there.href;
}

export interface HeldPage {
  /** The story's host. */
  host: string;
  /** This machine's name. */
  self: string;
  /** The machine that holds the site now; null where no other machine is known to (this one has not taken it over yet). */
  holder: string | null;
  /** What the holder's heartbeat says; null when it could not be read. */
  alive: boolean | null;
  href: string | null;
  /** When to ask again (epoch ms), and now. */
  until: number;
  now: number;
}

/** "a minute", "3 minutes": how long to wait, rounded up. */
export function waitWords(ms: number): string {
  const minutes = Math.max(1, Math.ceil(ms / 60_000));
  return minutes === 1 ? "a minute" : `${minutes} minutes`;
}

/** The body of the page. */
export function heldBody(p: HeldPage): string {
  const host = escape(p.host);
  const self = escape(p.self);
  if (p.holder === null) {
    return (
      `<h1>Not ready on ${self} yet</h1>` +
      `<p>${self} may not read ${host} yet: it has just started, or it is taking the site over from another machine. Nothing was opened on the site.</p>` +
      `<p>Try this story again in about ${waitWords(p.until - p.now)}.</p>`
    );
  }
  const holder = escape(p.holder);
  const why = `<p><strong>${holder}</strong> is the machine that reads ${host} now, so ${self} did not open the story. Nothing was opened on the site.</p>`;
  if (p.href !== null) {
    return `<h1>This story opens on ${holder}</h1>${why}<p><a href="${escape(p.href)}" rel="noreferrer noopener">Open this story on ${holder}</a></p>`;
  }
  return (
    `<h1>Not opened on ${self}</h1>${why}` +
    (p.alive === true
      ? `<p>Open it from ${holder}'s own page. (${holder} does not tell the other machines its address, so there is no link here.)</p>`
      : p.alive === false
        ? `<p>${holder} has not been heard from for more than a minute. If it stays silent, ${self} takes the site over by itself, usually within a few minutes; then try this story again.</p>`
        : `<p>Whether ${holder} is running could not be read just now. Open the story from its own page, or try here again in a few minutes.</p>`)
  );
}
