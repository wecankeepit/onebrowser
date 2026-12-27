/**
 * Card AB1f3 (the manager's ruling of 22 December 2026): the `metadata` dependency of the loan runner, which nothing implemented. An anonymous read of one
 * item's public metadata, `https://archive.org/metadata/<item>`, made by the daemon's own HTTP client (no cookie, no key, no browser) and counted: one `page`
 * step of the `iarchive` budget first (the 5 s gap, the one Archive budget, refused by name while the stop is set), then the answer's status told to
 * `home-archive` (a 429 or a dropped connection stops it for the hour, a 5xx counts toward the three in a row; a request that never left us tells nothing).
 *
 * What the runner needs of it: whether the item is restricted (the only kind this route borrows: a public item's text is public, take it from the cloud),
 * missing, or unreadable; and the leaf count (`imagecount`) for `pages: "all"`. Nothing of the body is kept or logged: the verdict and a count leave here.
 */
import { retryAfterMs, type ArchiveAnswer } from "../home-archive/index.ts";
import { reachOf } from "../policy/reach.ts";
import type { MetadataRead } from "./lifecycle.ts";

/** A metadata answer is a few kB to a few MB (the file list); one that is larger is not read. */
export const MAX_METADATA_BYTES = 8 * 1024 * 1024;
export const METADATA_TIMEOUT_MS = 20_000;

export interface MetadataDeps {
  fetch: (url: string, init: { signal: AbortSignal; headers: Record<string, string> }) => Promise<{ status: number; headers: { get(name: string): string | null }; text(): Promise<string> }>;
  /** One `page` step of the `iarchive` budget (throws `IArchiveStopped`, `PacedError` or `HeldElsewhereError`, which the runner answers by name). */
  step: () => Promise<unknown>;
  /** `HomeArchive.told`: what an Archive request came back as. */
  told: (answer: ArchiveAnswer, kind?: undefined, retryAfterMs?: number | null) => string | null;
  now?: () => number;
}

/** The verdict of a parsed metadata answer. Exported for its tests. */
export function metadataVerdict(status: number, body: string): MetadataRead {
  if (status === 404) return { verdict: "missing", imagecount: null };
  if (status < 200 || status >= 300) return { verdict: "unreadable", imagecount: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { verdict: "unreadable", imagecount: null };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { verdict: "unreadable", imagecount: null };
  const keys = Object.keys(parsed as Record<string, unknown>);
  // The Archive answers `{}` for an identifier it does not have.
  if (keys.length === 0) return { verdict: "missing", imagecount: null };
  const meta = (parsed as { metadata?: unknown }).metadata;
  if (typeof meta !== "object" || meta === null || Array.isArray(meta)) return { verdict: "unreadable", imagecount: null };
  const fields = meta as Record<string, unknown>;
  const text = (value: unknown): string => (Array.isArray(value) ? String(value[0] ?? "") : String(value ?? "")).trim().toLowerCase();
  const restricted = text(fields["access-restricted-item"]) === "true" || text(fields["lending___status"]) !== "";
  const raw = text(fields["imagecount"]);
  const imagecount = /^\d{1,7}$/.test(raw) && Number(raw) > 0 ? Number(raw) : null;
  return { verdict: restricted ? "restricted" : "open", imagecount };
}

export function makeMetadataReader(deps: MetadataDeps): (item: string) => Promise<MetadataRead> {
  const now = deps.now ?? Date.now;
  return async (item) => {
    await deps.step();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), METADATA_TIMEOUT_MS);
    timer.unref?.();
    try {
      const response = await deps.fetch(`https://archive.org/metadata/${encodeURIComponent(item)}`, { signal: controller.signal, headers: { accept: "application/json" } });
      deps.told(response.status, undefined, response.status === 429 ? retryAfterMs(response.headers.get("retry-after"), now()) : null);
      if (response.status < 200 || response.status >= 300) return metadataVerdict(response.status, "");
      const body = await response.text();
      if (body.length > MAX_METADATA_BYTES) return { verdict: "unreadable", imagecount: null };
      return metadataVerdict(response.status, body);
    } catch (error) {
      // Card LC2: the name was not looked up, or this machine had no network: the Archive saw nothing, so nothing is told of it.
      if (reachOf(error) === "never_reached") return { verdict: "unreadable", imagecount: null };
      // No answer at all: a refused connection and anything else that dropped are told as the Archive's own words for it (never the error's text).
      const refused = /ECONNREFUSED/.test(`${(error as { code?: string }).code ?? ""} ${(error as { cause?: { code?: string } }).cause?.code ?? ""}`);
      deps.told(refused ? "refused" : "dropped");
      return { verdict: "unreadable", imagecount: null };
    } finally {
      clearTimeout(timer);
    }
  };
}
