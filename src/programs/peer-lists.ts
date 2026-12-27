/**
 * Card ML1 (contract program-seats §30): the other living machines' lists of a program's models, from the catalogs they publish (`nodes/{node}/catalog/{surface}`). A level moves to
 * the newest version every living machine with that program lists, so each peer's own catalog is read; a machine without a fresh heartbeat does not count, nor one with no catalog
 * of the surface (it has not that program on). A read that fails answers null, and the caller keeps what it had: nothing moves on a guess.
 */
import type { Listed, PeerList } from "./lines.ts";

/** A peer's published `models` as lists: ids and the efforts each lists. Anything that is not that shape is left out; a catalog with no usable model is not a list. */
export function listedFromCatalog(data: Record<string, unknown> | null | undefined): Listed[] | null {
  const models = data?.["models"];
  if (!Array.isArray(models)) return null;
  const out: Listed[] = [];
  for (const raw of models) {
    const m = raw as { id?: unknown; efforts?: unknown } | null;
    if (!m || typeof m.id !== "string" || m.id === "" || m.id.length > 200) continue;
    out.push({ id: m.id, efforts: Array.isArray(m.efforts) ? m.efforts.filter((e): e is string => typeof e === "string") : [] });
  }
  return out.length ? out : null;
}

/** A peer's published `lines` as lists per level (model and efforts); null where it has none (an older build), and anything not of that shape left out. */
export function linesFromCatalog(data: Record<string, unknown> | null | undefined): Record<string, Listed[]> | null {
  const lines = data?.["lines"];
  if (!lines || typeof lines !== "object" || Array.isArray(lines)) return null;
  const out: Record<string, Listed[]> = {};
  for (const [level, raw] of Object.entries(lines as Record<string, unknown>)) {
    if (!Array.isArray(raw)) continue;
    const list: Listed[] = [];
    for (const m of raw as ({ model?: unknown; efforts?: unknown } | null)[]) {
      if (!m || typeof m.model !== "string" || m.model === "" || m.model.length > 200) continue;
      list.push({ id: m.model, efforts: Array.isArray(m.efforts) ? m.efforts.filter((e): e is string => typeof e === "string") : [] });
    }
    out[level] = list;
  }
  return out;
}

export interface PeerListsDeps {
  /** The other nodes with whether each is alive by its heartbeat (PeerNodes.list). `alive: null` is a heartbeat that could not be read. */
  nodes: () => Promise<readonly { node: string; alive: boolean | null }[]>;
  /** One node's published catalog document of a surface, or null where there is none. */
  catalog: (node: string, surface: string) => Promise<Record<string, unknown> | null>;
}

/** The lists of the living peers; null where any living peer's catalog, or a peer's heartbeat, could not be read. */
export async function peerLists(deps: PeerListsDeps, surface: string): Promise<PeerList[] | null> {
  const lists: PeerList[] = [];
  for (const peer of await deps.nodes()) {
    if (peer.alive === null) return null;
    if (!peer.alive) continue;
    let doc: Record<string, unknown> | null;
    try {
      doc = await deps.catalog(peer.node, surface);
    } catch {
      return null;
    }
    const list = listedFromCatalog(doc);
    if (list) lists.push({ models: list, lines: linesFromCatalog(doc) });
  }
  return lists;
}
