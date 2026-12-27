/**
 * The Make tab's sources (29 October 2026, the owner's asks): what each was
 * last read as, its default tick, and the curator order, the same on the
 * daemon's page, its route and the mirror's copy for the twin. A save is
 * checked here once, whether it came by the route or the twin's request.
 */
import { inOrder } from "../api/front-page.ts";
import type { Store } from "../store/index.ts";
import type { BmoretgifFiles } from "./files.ts";

/** A block source as the routes are given it (sources.ts's BmoretgifSource, read loosely). */
export type SourceLike = { id: string; label: string; url?: string; home?: string | undefined; kind?: string; curation?: string; submit?: string };

/** A source as the Make tab lists it, in the curator order. */
export interface ListedSource {
  id: string;
  label: string;
  kind: string | null;
  /** Where a sponsor asks it for a listing (sources.ts `submit`), or null when the config gives none. */
  submit: string | null;
  url: string | null;
  home: string | null;
  /** How it is curated, one sentence (sources.ts `curation`), or null when the config gives none. */
  curation: string | null;
  /** Ticked by default: read by a make that names no sources. */
  enabled: boolean;
  /** Starred by the operator: carried to collation as the make's starred sources. */
  starred: boolean;
  /** The page its newest capture read (a located article's or calendar's own address), or null when none. */
  lastRead: string | null;
  /** The pages read to reach it, the last being lastRead; empty for a calendar. */
  lastReadHops: string[];
  lastReadAt: string | null;
  /** The run that read it: the one going then, or the last started before. */
  lastReadRun: number | null;
}

type SettingsStore = Pick<Store, "bmoretgifSourceOrder" | "bmoretgifSourceEnabled" | "bmoretgifSourceStarred" | "bmoretgifRunAt">;

/** The block's source ids a make that names none reads: every one not saved off, in the block's order. */
export function enabledSources(sources: readonly { id: string }[], store: Pick<Store, "bmoretgifSourceEnabled">): string[] {
  const saved = store.bmoretgifSourceEnabled();
  return sources.filter((source) => saved.get(source.id) !== false).map((source) => source.id);
}

/** The block's starred source ids, in the block's order. */
export function starredSources(sources: readonly { id: string }[], store: Pick<Store, "bmoretgifSourceStarred">): string[] {
  const starred = new Set(store.bmoretgifSourceStarred());
  return sources.filter((source) => starred.has(source.id)).map((source) => source.id);
}

/** Every source, in the curator order, with its tick, its star and its last read. */
export function listedSources(sources: readonly SourceLike[], store: SettingsStore, files: Pick<BmoretgifFiles, "latestCapture"> | null): ListedSource[] {
  const on = new Set(enabledSources(sources, store));
  const starred = new Set(starredSources(sources, store));
  return inOrder(sources, store.bmoretgifSourceOrder()).map((source) => {
    const capture = files?.latestCapture(source.id) ?? null;
    const page = capture && "finalUrl" in capture ? capture : null;
    const at = capture?.capturedAt ?? null;
    return {
      id: source.id,
      label: source.label,
      kind: source.kind ?? null,
      url: source.url ?? null,
      home: source.home ?? null,
      curation: source.curation ?? null,
      submit: source.submit ?? null,
      enabled: on.has(source.id),
      starred: starred.has(source.id),
      lastRead: page ? page.finalUrl : (capture?.url ?? null),
      lastReadHops: page ? [...page.hops] : [],
      lastReadAt: at,
      lastReadRun: at ? store.bmoretgifRunAt(at) : null,
    };
  });
}

/**
 * `{ order?, enabled?, starred? }`, at least one: `order` lists sources, each once (one left out keeps its place
 * after the named ones); `enabled` lists the ticked ones, each once, every other source of the block saved off;
 * `starred` the starred ones, each once, possibly none. The save the store takes, or why not.
 */
export function checkSourcesSave(
  body: { order?: unknown; enabled?: unknown; starred?: unknown },
  known: readonly string[],
): { order?: string[]; enabled?: Map<string, boolean>; starred?: string[] } | { error: string } {
  const ids = new Set(known);
  const list = (value: unknown, name: string): string[] | string => {
    if (!Array.isArray(value) || !value.every((id) => typeof id === "string" && ids.has(id)) || new Set(value).size !== value.length) {
      return `"${name}" must list sources, each once, from ${known.join(", ")}`;
    }
    return value as string[];
  };
  if (body.order === undefined && body.enabled === undefined && body.starred === undefined) return { error: 'name "order", "enabled", "starred" or more than one' };
  const out: { order?: string[]; enabled?: Map<string, boolean>; starred?: string[] } = {};
  if (body.order !== undefined) {
    const order = list(body.order, "order");
    if (typeof order === "string") return { error: order };
    out.order = order;
  }
  if (body.enabled !== undefined) {
    const enabled = list(body.enabled, "enabled");
    if (typeof enabled === "string") return { error: enabled };
    if (enabled.length === 0) return { error: '"enabled" must tick at least one source' };
    const ticked = new Set(enabled);
    out.enabled = new Map(known.map((id) => [id, ticked.has(id)]));
  }
  if (body.starred !== undefined) {
    const starred = list(body.starred, "starred");
    if (typeof starred === "string") return { error: starred };
    out.starred = starred;
  }
  return out;
}
