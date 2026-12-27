/**
 * The owner's standing preferences, M40's editable stage (plan 589b9a4,
 * item 7; plan 7e02b60): rules an edit left when the owner chose
 * "always", applied by collation before any model call. Each is keyed by
 * what it names: a sponsor's host, a curator, a venue, or a registry
 * happening (its id, as text). Never above the goals (item 11): a
 * preference never admits what a binding rule leaves out, and the
 * owner's own include on a Friday overrides one that would leave it out.
 *
 * The rules and their values:
 * - `never-primary`: its host (or a curator's links) never the primary;
 * - `exclude`: left out, "you always leave these out";
 * - `crop`: its pictures cropped first, `value` the part kept ({x, y, w, h}
 *   as fractions), e.g. a sponsor's flyers losing their bottom logo strip;
 * - `merge-with`: one happening with the registry happening `value` names;
 * - `section`: placed in the section `value` names.
 */
import type { BmoretgifPreference } from "../store/index.ts";
import { type IssueSection, venueKey } from "./issue.ts";
import type { Crop } from "./reencode.ts";
import { SECTION_MOVES, SECTIONS } from "./edits.ts";

/** What a happening is known by, for matching a preference to it. */
export interface Facts {
  /** The hosts of its links, `www.` dropped. */
  hosts: readonly string[];
  venues: readonly (string | null)[];
  curators: readonly string[];
  /** Its registry happenings: the record it was found by, and any its links name. */
  happenings: readonly number[];
}

export const hostOf = (url: string | null | undefined): string | null => {
  try {
    return url ? new URL(url).hostname.toLowerCase().replace(/^www\./, "") : null;
  } catch {
    return null;
  }
};

/** A host under a preference's host: "tickets.metrobmore.com" is metrobmore.com's. */
export const underHost = (host: string | null, key: string): boolean => {
  const k = key.toLowerCase().replace(/^www\./, "");
  return host !== null && (host === k || host.endsWith(`.${k}`));
};

export function matches(preference: BmoretgifPreference, facts: Facts): boolean {
  switch (preference.key_kind) {
    case "sponsor_host":
      return facts.hosts.some((h) => underHost(h, preference.key));
    case "curator":
      return facts.curators.includes(preference.key);
    case "venue": {
      const key = venueKey(preference.key);
      return key !== "" && facts.venues.some((v) => venueKey(v) === key);
    }
    case "happening":
      return facts.happenings.includes(Number(preference.key));
  }
}

/** A crop preference's part kept, when it is one: a box inside the picture, no smaller than a tenth of it each way. */
export function cropOf(preference: BmoretgifPreference): Crop | null {
  const v = preference.value as Record<string, unknown> | null;
  const [x, y, w, h] = ["x", "y", "w", "h"].map((k) => v?.[k]);
  if (![x, y, w, h].every((n) => typeof n === "number" && Number.isFinite(n))) return null;
  const box = { x: x as number, y: y as number, w: w as number, h: h as number };
  if (box.x < 0 || box.y < 0 || box.w < 0.1 || box.h < 0.1 || box.x + box.w > 1.0001 || box.y + box.h > 1.0001) return null;
  return box;
}

export function sectionOf(preference: BmoretgifPreference): IssueSection | null {
  return SECTIONS.includes(preference.value as IssueSection) ? (preference.value as IssueSection) : null;
}

/** A merge preference's other happening, when it names one. */
export function mergeOf(preference: BmoretgifPreference): number | null {
  const v = preference.value;
  return typeof v === "number" && Number.isInteger(v) && v > 0 ? v : null;
}

/**
 * Why a rule's value is not one, for the route's 400 (plan 01a32f4): null when it is. never-primary and exclude take
 * none; whether a merge's id is a happening is the route's to ask the store.
 */
export function preferenceValueError(rule: BmoretgifPreference["rule"], value: unknown): string | null {
  const as = { rule, value } as BmoretgifPreference;
  switch (rule) {
    case "crop":
      return cropOf(as) ? null : '"remember.value" must be the part kept, {x, y, w, h} as fractions of the picture, each side at least 0.1 and inside it';
    case "section":
      return sectionOf(as) || value === "standing" ? null : `"remember.value" must be one of ${SECTION_MOVES.join(", ")}`;
    case "merge-with":
      return mergeOf(as) !== null ? null : '"remember.value" must be the registry id of the happening it is one with';
    case "never-primary":
    case "exclude":
      return value === undefined || value === null ? null : `"remember.value" is not taken by ${rule}`;
  }
}

/** One crop inside another: `inner` as fractions of what `outer` kept, as fractions of the whole. */
export function inside(outer: Crop, inner: Crop): Crop {
  return { x: outer.x + inner.x * outer.w, y: outer.y + inner.y * outer.h, w: inner.w * outer.w, h: inner.h * outer.h };
}
