/**
 * Card R1d: `holds.peers` names the other nodes that may hold an identity, either as a list (each of them for every identity) or as a map from
 * node to the identities that node may hold (`{linuxbox: [anon]}`). An identity no peer lists is solo for this node (R1b), whatever else is.
 */
export type HoldsPeers = readonly string[] | Readonly<Record<string, readonly string[]>>;

/** Every node named, in either form. */
export function peerNodes(peers: HoldsPeers): string[] {
  return Array.isArray(peers) ? [...peers] : Object.keys(peers);
}

/** The nodes other than `self` that may hold `identity`: the list form means every identity; the map form, the ones the node lists. */
export function peersFor(peers: HoldsPeers, identity: string, self: string): string[] {
  if (Array.isArray(peers)) return peers.filter((node) => node !== self);
  return Object.entries(peers as Readonly<Record<string, readonly string[]>>)
    .filter(([node, identities]) => node !== self && identities.includes(identity))
    .map(([node]) => node);
}
