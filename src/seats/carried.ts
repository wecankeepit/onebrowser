/**
 * Card CT1 (contract multi-node §14.4): the newest good catalog of a web seat goes with the state of the readings job, so the node that takes the job over works from
 * the models the other one last read.
 *
 * What crosses is what the site's own page calls things: modes, model labels and names, effort words, tools, and the plan word the two must agree on. Not the
 * account's memory setting, an address, a reading's check, a refused reading or a mark a turn set. Known models and "signed in here" stay two things: a node takes a
 * catalog only over one of its own, and keeps its own proof (`readAt`, `check`, `refusing`), so a seat that is closed here stays closed.
 */
import {
  carriedEffort,
  catalogFrom,
  levelHolds,
  withRows,
  type Level,
  type LevelTable,
  type NoRow,
  type OpenRouterRow,
  type Reading,
  type ReadingMode,
  type SeatCatalog,
} from "./catalog.ts";
import { worseThan } from "./read.ts";
import type { StoredSeatCatalog, TakenSeatCatalog } from "../store/index.ts";

/** The most a site's catalog may weigh in the state, in bytes of JSON (the three of them are about 10 KB). */
export const CARRIED_MAX_BYTES = 32 * 1024;
/** How far ahead of this node's clock a reading's time may be. */
export const CARRIED_AHEAD_MS = 5 * 60_000;

/** A site's entry in the job's state. */
export interface CarriedCatalog {
  by: string;
  readAt: string;
  /** JSON: `{plan, modes}`, as `wireOf` writes it. */
  catalog: string;
}

/** What crosses of a catalog, field by field: nothing the catalog may gain later goes along by itself. */
function wireOf(catalog: SeatCatalog): string {
  return JSON.stringify({
    plan: catalog.plan,
    modes: catalog.modes.map((m) => ({
      id: m.id,
      label: m.label,
      via: m.via,
      models: m.models.map((x) => ({ label: x.label, path: x.path, names: x.names, state: x.state, ...(x.lockedWhy ? { lockedWhy: x.lockedWhy } : {}) })),
      effort: m.effort ? { label: m.effort.label, kind: m.effort.kind, values: m.effort.values, positions: m.effort.positions, notes: m.effort.notes } : null,
      tools: m.tools.map((t) => ({ label: t.label, ...(t.on ? { on: true } : {}) })),
      ...(m.searchAlwaysOn ? { searchAlwaysOn: true } : {}),
    })),
  });
}

/** A stored catalog as the job's state carries it: one taken over goes on unchanged, with the node that read it and when. Its size is the caller's to judge. */
export function carriedOf(stored: StoredSeatCatalog, node: string): CarriedCatalog {
  if (stored.taken) return { by: stored.taken.by, readAt: stored.taken.readAt, catalog: stored.taken.catalog };
  // The catalog's own time: a later reading that found nothing (card G0) moves the row's, not what the catalog shows.
  return { by: node, readAt: new Date(stored.catalog.readAt ?? stored.readAt).toISOString(), catalog: wireOf(stored.catalog) };
}

export interface TakeTables {
  rows?: readonly OpenRouterRow[];
  noRow?: readonly NoRow[];
  levels?: LevelTable;
}

/**
 * The catalog this node works from after taking `offered` over its own, or why it does not; null where there is nothing to say (its own again, or no newer than the
 * one in use). It is judged as a reading of this node's own is: rebuilt through the site's table, with nothing of it dropped, and not worse than the one in use.
 */
export function takeCarried(stored: StoredSeatCatalog, offered: unknown, node: string, now: number, tables: TakeTables): { catalog: SeatCatalog; taken: TakenSeatCatalog } | { why: string } | null {
  if (!offered || typeof offered !== "object") return { why: "it could not be read" };
  const { by, readAt, catalog: wire } = offered as Record<string, unknown>;
  if (typeof by !== "string" || !/^[a-z0-9][a-z0-9-]{0,39}$/i.test(by) || typeof readAt !== "string" || typeof wire !== "string") return { why: "it could not be read" };
  if (by === node) return null;
  const at = Date.parse(readAt);
  if (!Number.isFinite(at)) return { why: "it carries no time" };
  if (at > now + CARRIED_AHEAD_MS) return { why: "its time is ahead of this machine's clock" };
  if (at <= Date.parse(stored.catalog.readAt ?? stored.readAt)) return null;
  if (Buffer.byteLength(wire) > CARRIED_MAX_BYTES) return { why: "it is too large" };
  const when = new Date(at).toISOString();
  const site = stored.site;
  try {
    const theirs = JSON.parse(wire) as { plan: string | null; modes: { id: string; label: string; via: string[]; models: { label: string; path: string[]; names: string | null; state: string | null; lockedWhy?: string }[]; effort: unknown; tools: { label: string; on?: boolean }[]; searchAlwaysOn?: boolean }[] };
    if ((theirs.plan ?? null) !== (stored.catalog.plan ?? null)) return { why: "it is of another plan" };
    const reading: Reading = {
      site,
      reached: "home",
      foundMode: null,
      plan: theirs.plan ?? null,
      modes: theirs.modes.map(
        (m): ReadingMode => ({
          mode: m.label,
          via: m.via,
          address: null,
          models: m.models.map((x) => ({ label: x.label, description: x.names, path: x.path, state: x.state, lockedWhy: x.lockedWhy ?? null })),
          effort: null,
          tools: m.tools.map((t) => ({ label: t.label, description: null, path: [], state: null })),
          modelFound: null,
          modelCurrent: null,
          searchAlwaysOn: m.searchAlwaysOn === true,
        }),
      ),
      temporaryChat: null,
      memory: null,
    };
    const made = catalogFrom(reading, when, { openrouter: tables.rows, noRow: tables.noRow, prior: stored.catalog });
    if (!made) return { why: "it could not be read" };
    if (Object.values(made.dropped).some((n) => (n ?? 0) > 0)) return { why: "it holds something this machine's own table does not" };
    for (const [i, mode] of made.catalog.modes.entries()) {
      const from = theirs.modes[i]!;
      const effort = carriedEffort(site, mode, from.effort);
      if (mode.id !== from.id || effort === undefined || mode.models.some((x, n) => x.names !== (from.models[n]!.names ?? null))) return { why: "it holds something this machine's own table does not" };
      mode.effort = effort;
      for (const tool of mode.tools) if (tool.does === "browser" || tool.does === "connector") tool.on = from.tools.some((t) => t.label === tool.label && t.on === true);
    }
    const worse = worseThan(stored.catalog, made.catalog, made.dropped);
    if (worse) return { why: worse };
    // Only the modes this node has read itself: another one has no proof of its own here, so it stays closed by not being there.
    const modes = made.catalog.modes.flatMap((m) => {
      const own = stored.catalog.modes.find((o) => o.id === m.id);
      if (!own) return [];
      const { refusing: _theirs, ...rest } = m;
      return [{ ...rest, address: own.address, ...(own.refusing ? { refusing: own.refusing } : {}) }];
    });
    const catalog = withRows({ ...stored.catalog, readAt: when, modes, levels: {} }, { rows: [...(tables.rows ?? [])], noRow: [...(tables.noRow ?? [])] });
    for (const [key, choice] of Object.entries(tables.levels?.[site] ?? {})) if (choice && levelHolds(catalog, choice)) catalog.levels[Number(key) as Level] = { ...choice };
    // A difference a turn found here stands until a reading later than it is taken.
    const differs = stored.taken?.differsAt && Date.parse(stored.taken.differsAt) >= at ? { differsAt: stored.taken.differsAt } : {};
    return { catalog, taken: { by, readAt: when, catalog: wire, ...differs } };
  } catch {
    return { why: "it could not be read" };
  }
}

/** When the reading was made that a stored catalog shows, wherever that was. */
export const shownReadAt = (stored: { readAt: string; taken?: TakenSeatCatalog | null }): string => stored.taken?.readAt ?? stored.readAt;
