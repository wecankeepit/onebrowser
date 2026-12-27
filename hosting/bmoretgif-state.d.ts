/**
 * Types for `bmoretgif-state.js`, plain browser JavaScript served as-is by
 * the hosted mirror. Minimal on purpose, as compare.d.ts is: what the tests use.
 */
import type { Issue } from "../src/bmoretgif/issue.ts";

export interface MirrorMeta {
  latest?: string;
  fridays?: string[];
  publishedAt?: string;
  /** The latest weekend's last finished run (plan 87860cc). */
  latestRun?: { id?: number; friday?: string; state?: string; finished?: string | null; read?: number | null; sources?: number | null; reason?: string | null } | null;
  /** The Make tab's sources (fc6c544), in the curator order, with the ticked and starred ids. */
  sources?: { id: string; label?: string; kind?: string | null; url?: string | null; home?: string | null; enabled?: boolean; starred?: boolean; lastRead?: string | null; lastReadHops?: string[]; lastReadAt?: string | null; lastReadRun?: number | null }[];
  order?: string[];
  enabled?: string[];
  starred?: string[];
}
export interface MirrorWeekend {
  friday?: string;
  /** The bridge's payload, one JSON string as published: pictures as {width, height}, no paths. */
  issue?: unknown;
  counts?: Record<string, unknown> | null;
  /** The run its issue came from (c4fba3d); absent from older documents. */
  runId?: number | null;
  pictures?: string[];
  publishedAt?: string;
  /** Publish's newest preview (plan 316f530): its pages copied under /preview/{k}. */
  preview?: { n?: unknown; at?: unknown; pages?: unknown; current?: unknown; published?: unknown; cards?: unknown } | null;
}

export function fridayToShow(search: string, meta: MirrorMeta | null): string | null;
export function issueOf(weekendDoc: MirrorWeekend | null): Issue | null;
export function stateFrom(
  meta: MirrorMeta | null,
  weekendDoc: MirrorWeekend | null,
  fridays?: string[],
): {
  enabled: true;
  weekend: Issue["weekend"] | null;
  status: { running: false; why: null; friday: null; startedAt: null };
  latest: { id: number | null; friday: string | null; state: "ok"; finished: string | null; doc_url: null; pdf_url: null; counts: unknown; startedBy: string | null } | null;
  issue: Issue | null;
  operator: false;
  mirror: true;
  fridays: string[];
  copiedAt: string | null;
  setAside: { finished: string | null; read: number | null; sources: number | null; reason: string | null } | null;
  sources?: NonNullable<MirrorMeta["sources"]>;
};
export function pictureUrl(pictureDoc: { contentType?: unknown; base64?: unknown } | null): string | null;
export function previewFrom(weekendDoc: MirrorWeekend | null): { friday: string; preview: { n: number; at: string | null; pages: number; current: boolean; published: unknown; cards?: { page: number; id: string }[] } } | null;
export function previewPageUrl(pageDoc: { n?: unknown; k?: unknown; contentType?: unknown; base64?: unknown } | null, n?: number): string | null;
export function hasPicture(weekendDoc: MirrorWeekend | null, id: string): boolean;
export function runRequestFrom(
  body: { friday?: unknown; sources?: unknown; fresh?: unknown; pictures?: unknown } | null,
  uid: string,
  at: unknown,
): { friday: string | null; sources: string[] | null; fresh: boolean; pictures: "now" | "later"; at: unknown; by: string };
export function sourcesRequestFrom(
  body: { order?: unknown; enabled?: unknown; starred?: unknown } | null,
  uid: string,
  at: unknown,
): { order: string[]; enabled: string[]; starred: string[]; at: unknown; by: string };
export function sourcesSaid(data: { status?: string | null; message?: string | null } | null | undefined): { said: string; refused: boolean };
export function requestSaid(data: { status?: string | null; runId?: number | null; message?: string | null } | null | undefined): string;

