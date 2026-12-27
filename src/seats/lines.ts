/**
 * Card ML1 (contract proposals/program-seats.md §30): the web seats' levels follow their line too. A level is a mode, a model's label and an effort. Where the mode's list holds a newer
 * version of the model's line ("Opus 5.5" → "Opus 5.6") with the same effort, or the effort is a stop named with its model ("6.3 Astra Light": the line is that name without its
 * version, on the same model row), the level runs on it and the row says `movedFrom`. The rule is `resolveModel`'s (src/programs/lines.ts): never an older version than the floor, only
 * what every living machine lists, only a version that is not locked, and a name with no version read for certain stays. This class holds what that needs beyond a catalog: the other
 * machines' lists, read in the background, and what has been said (`level.moved` once for a move, `level.held_back` once for a reason).
 *
 * Refusals are not part of it: a label the site does not show is refused before anything is sent, so no version is ever remembered as refused here.
 */
import type { EventLevel } from "../api/status.ts";
import { resolveModel, type Listed, type NewerWhy } from "../programs/lines.ts";
import { levelFailure, type LevelChoice, type SeatCatalog } from "./catalog.ts";

/** What a peer's published web catalog says of one mode: its model labels (locked ones left out) and its effort values. */
export interface PeerMode {
  id: string;
  labels: string[];
  efforts: string[];
}

export const PEER_SEAT_LISTS_TTL_MS = 2 * 60_000;

/** A peer's published catalog document as modes of labels and efforts; null where it has none. Labels and effort values only. */
export function peerModesFrom(data: Record<string, unknown> | null | undefined): PeerMode[] | null {
  const modes = data?.["modes"];
  if (!Array.isArray(modes)) return null;
  const out: PeerMode[] = [];
  for (const raw of modes) {
    const m = raw as { id?: unknown; models?: unknown; effort?: { values?: unknown } | null } | null;
    if (!m || typeof m.id !== "string" || !Array.isArray(m.models)) continue;
    const labels = (m.models as { label?: unknown; state?: unknown }[]).filter((x) => x && typeof x.label === "string" && x.state !== "locked").map((x) => x.label as string);
    const efforts = Array.isArray(m.effort?.values) ? (m.effort!.values as unknown[]).filter((v): v is string => typeof v === "string") : [];
    out.push({ id: m.id, labels, efforts });
  }
  return out.length ? out : null;
}

/** The living peers' modes of a site, from the catalogs they publish; null where a peer's heartbeat or catalog could not be read, `[]` where none is living. */
export async function peerSeatModes(
  deps: { nodes: () => Promise<readonly { node: string; alive: boolean | null }[]>; catalog: (node: string, site: string) => Promise<Record<string, unknown> | null> },
  site: string,
): Promise<PeerMode[][] | null> {
  const out: PeerMode[][] = [];
  for (const peer of await deps.nodes()) {
    if (peer.alive === null) return null;
    if (!peer.alive) continue;
    let doc: Record<string, unknown> | null;
    try {
      doc = await deps.catalog(peer.node, site);
    } catch {
      return null;
    }
    const modes = peerModesFrom(doc);
    if (modes) out.push(modes);
  }
  return out;
}

export interface SeatLinesDeps {
  /** The other living machines' modes of a site, `[]` where none is living, null where one could not be read. Absent: this machine is the only one. */
  peers?: (site: string) => Promise<readonly (readonly PeerMode[])[] | null>;
  record: (event: { level: EventLevel; type: string; msg: string }) => void;
  now?: () => number;
}

export type SeatLevelRow = LevelChoice & { movedFrom?: string; newer?: { model: string; why: NewerWhy } };

export class SeatLines {
  readonly #deps: SeatLinesDeps;
  readonly #peers = new Map<string, { at: number; lists: readonly (readonly PeerMode[])[] | null; reading: boolean }>();
  /** The lists a site's levels were last published with: a turn resolves on those, so a move shows in the catalog before a turn runs on it. */
  readonly #applied = new Map<string, readonly (readonly PeerMode[])[] | null>();
  readonly #said = new Map<string, string>();
  readonly #held = new Set<string>();

  constructor(deps: SeatLinesDeps) {
    this.#deps = deps;
  }

  #now(): number {
    return (this.#deps.now ?? Date.now)();
  }

  #peersFor(site: string): readonly (readonly PeerMode[])[] | null {
    const read = this.#deps.peers;
    if (!read) return [];
    const held = this.#peers.get(site);
    if (!held || (!held.reading && this.#now() - held.at >= PEER_SEAT_LISTS_TTL_MS)) {
      const entry = { at: this.#now(), lists: held?.lists ?? null, reading: true };
      this.#peers.set(site, entry);
      void read(site)
        .then((lists) => lists, () => null)
        .then((lists) => {
          entry.lists = lists ?? entry.lists;
          entry.reading = false;
          entry.at = this.#now();
        });
    }
    return (this.#peers.get(site) ?? held)?.lists ?? null;
  }

  /**
   * The level as it runs: the configured choice, or the newest version of its model's line, or of its effort's, that this catalog's mode lists (not locked, the effort valid on it)
   * and every living machine lists the same. Before the other machines' lists have been read nothing moves.
   */
  follow(catalog: SeatCatalog, choice: LevelChoice, publishing = false): SeatLevelRow {
    const mode = catalog.modes.find((m) => m.id === choice.mode);
    let peers: readonly (readonly PeerMode[])[] | null;
    if (publishing || !this.#applied.has(catalog.site)) {
      peers = this.#peersFor(catalog.site);
      if (publishing) this.#applied.set(catalog.site, peers);
    } else peers = this.#applied.get(catalog.site) ?? null;
    if (!mode || peers === null) return { ...choice };
    const peerModes = peers.map((list) => list.find((m) => m.id === mode.id)).filter((m): m is PeerMode => m !== undefined);
    let label = choice.modelLabel;
    let effort = choice.effort;
    let movedFrom: string | undefined;
    let newer: SeatLevelRow["newer"];
    // The model's line: a label's version, on the same effort.
    const own: Listed[] = mode.models.filter((m) => m.state !== "locked").map((m) => ({ id: m.label, efforts: effort !== null && levelFailure(catalog, { ...choice, modelLabel: m.label }) === null ? [effort] : [] }));
    const byLabel = resolveModel(choice.modelLabel, effort, { own, peers: peerModes.map((p) => p.labels.map((l): Listed => ({ id: l, efforts: effort !== null ? p.efforts : [] }))) });
    if (byLabel.model !== choice.modelLabel) {
      label = byLabel.model;
      movedFrom = choice.modelLabel;
    }
    newer = byLabel.newer;
    // The effort's line: a stop named with its model ("6.3 Astra Light"), on the same model row.
    if (effort !== null && mode.effort) {
      const stops: Listed[] = mode.effort.values.filter((v) => levelFailure(catalog, { ...choice, modelLabel: label, effort: v }) === null).map((v) => ({ id: v, efforts: null }));
      const byStop = resolveModel(effort, null, { own: stops, peers: peerModes.map((p) => p.efforts.map((v): Listed => ({ id: v, efforts: null }))) });
      if (byStop.model !== effort) {
        movedFrom ??= effort;
        effort = byStop.model;
      }
      newer ??= byStop.newer;
    }
    return { ...choice, modelLabel: label, effort, ...(movedFrom !== undefined ? { movedFrom } : {}), ...(newer ? { newer } : {}) };
  }

  /** The configured levels of a site as they run, saying each move and each held-back version once. */
  followAll(catalog: SeatCatalog, choices: Partial<Record<string, LevelChoice | undefined>>): Record<string, SeatLevelRow> {
    const out: Record<string, SeatLevelRow> = {};
    for (const [n, choice] of Object.entries(choices)) {
      if (!choice) continue;
      const row = this.follow(catalog, choice, true);
      out[n] = row;
      this.#say(catalog.site, n, row);
    }
    return out;
  }

  #say(site: string, n: string, row: SeatLevelRow): void {
    const key = `${site}:${n}`;
    const shown = `${row.modelLabel}|${row.effort ?? ""}`;
    const was = this.#said.get(key) ?? null;
    if (row.movedFrom !== undefined && was !== shown) {
      this.#deps.record({ level: "info", type: "level.moved", msg: `${site} level ${n}: now on ${row.modelLabel}${row.effort ? ` (${row.effort})` : ""}, the newest version of the line ${row.movedFrom} is on (the configured floor)` });
      this.#said.set(key, shown);
    } else if (row.movedFrom === undefined && was !== null) {
      this.#deps.record({ level: "info", type: "level.moved", msg: `${site} level ${n}: back on ${row.modelLabel}, the configured one` });
      this.#said.delete(key);
    }
    if (row.newer) {
      const held = `${key}:${row.newer.model}:${row.newer.why}`;
      if (!this.#held.has(held)) {
        this.#held.add(held);
        this.#deps.record({ level: "warn", type: "level.held_back", msg: `${site} level ${n}: ${row.newer.model} is newer than the level's own but not taken (${row.newer.why})` });
      }
    }
  }
}
