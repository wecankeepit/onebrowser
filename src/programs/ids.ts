/** Which request documents are for a program surface: by the `site` of the body, or by its `candidates` (card F2), whatever else the document holds. */
import { PROGRAM_SURFACE_IDS } from "../config/schema.ts";

export const PROGRAM_SURFACES: readonly string[] = PROGRAM_SURFACE_IDS;

const objectOf = (value: unknown): Record<string, unknown> | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

/**
 * The sites a body asks for: its candidates' where it has a non-empty list of them (the top-level `site` is then ignored,
 * contract section 12.3), else its own. A candidate that is not an object names no site.
 */
export function bodySites(body: unknown): string[] {
  const b = objectOf(body);
  if (!b) return [];
  const candidates = b["candidates"];
  if (Array.isArray(candidates) && candidates.length) return candidates.map((c) => String(objectOf(c)?.["site"]));
  return [String(b["site"])];
}

/**
 * A body is a program's when it names a program surface: with candidates, when any candidate does (a list that mixes program
 * and web sites is the program poll's to answer `invalid`, never left to no one); without, by its top-level `site`.
 */
export function isProgramDocument(data: Record<string, unknown>): boolean {
  return bodySites(data["body"]).some((site) => PROGRAM_SURFACES.includes(site));
}
