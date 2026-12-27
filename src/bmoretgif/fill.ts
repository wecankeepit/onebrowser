/**
 * What GET /api/bmoretgif and the public site's issue fill on an issue made before its cards carried them (plans
 * ef71ef8, e057b71): each card's starts, read back from its label, and its coords, from the stored places. Never
 * written back to the issue file.
 */
import { startsFromLabel } from "./issue.ts";

/**
 * The issue with `starts` on every card (plan ef71ef8), for the reader's filters: a card made before cards carried
 * them (run 57's) has them read back from its dayLabel by startsFromLabel, here, in the answer only; the issue file is
 * never written. A card with `starts` keeps them; one whose label cannot be read gets [] and passes the day and time
 * filters. The weekend's Saturday and Sunday are the Friday's next days where the file names only its Friday.
 */
export function withStarts<T extends { weekend?: { fri?: string; sat?: string; sun?: string }; happenings?: { dayLabel?: string | null; starts?: unknown }[] }>(issue: T, friday: string): T {
  const happenings = issue.happenings;
  if (!happenings?.some((card) => !Array.isArray(card.starts))) return issue;
  const after = (days: number) => new Date(Date.parse(`${friday}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
  const weekend = { fri: issue.weekend?.fri ?? friday, sat: issue.weekend?.sat ?? after(1), sun: issue.weekend?.sun ?? after(2) };
  return { ...issue, happenings: happenings.map((card) => (Array.isArray(card.starts) ? card : { ...card, starts: startsFromLabel(card.dayLabel ?? "", weekend) })) };
}

type Coords = { lat: number; lng: number };
type Placed = { address: string; matched_address: string | null; formatted_address: string | null; name: string | null; maps_url: string | null; lat: number | null; lon: number | null };

/**
 * An address as it may be written either way: case, punctuation, the common street words, the compass points and
 * Maryland. Both sides are keyed alike, so "North Avenue" is "n ave" in each.
 */
export function addressKey(address: string): string {
  const words: Record<string, string> = { street: "st", avenue: "ave", road: "rd", boulevard: "blvd", drive: "dr", place: "pl", north: "n", south: "s", east: "e", west: "w", maryland: "md", usa: "" };
  return address
    .toLowerCase()
    .replace(/[.,#]/g, " ")
    .split(/\s+/)
    .map((word) => words[word] ?? word)
    .filter(Boolean)
    .join(" ");
}

const isCoords = (value: unknown): value is Coords =>
  Boolean(value) && Number.isFinite((value as Coords).lat) && Number.isFinite((value as Coords).lng);

/**
 * The issue with `coords` on every card its stored place can give them (plan e057b71), for the reader's distance
 * filter: a card without them has them from bmoretgif_places, by its place's Maps link, else by its address (the
 * lookup's, the Places hit's or the Census match's, written either way); a standing row by its venue's name, where
 * that name is one place. In the answer only; the issue file is never written. A card no place matches is left
 * without coords and passes the filter. `places` is asked only when a card or row lacks them.
 */
export function withCoords<
  T extends {
    happenings?: { coords?: unknown; address?: string | null; place?: { mapsUrl?: string | null; address?: string | null } | null }[];
    standing?: { coords?: unknown; venue?: string | null }[];
  },
>(issue: T, places: () => readonly Placed[]): T {
  const cards = issue.happenings ?? [];
  const rows = issue.standing ?? [];
  if (!cards.some((card) => !isCoords(card.coords)) && !rows.some((row) => !isCoords(row.coords))) return issue;
  const byLink = new Map<string, Coords>();
  const byAddress = new Map<string, Coords>();
  const byName = new Map<string, Coords | null>();
  for (const place of places()) {
    if (place.lat === null || place.lon === null) continue;
    const at = { lat: place.lat, lng: place.lon };
    if (place.maps_url) byLink.set(place.maps_url, at);
    for (const address of [place.address, place.formatted_address, place.matched_address]) if (address) byAddress.set(addressKey(address), at);
    // A name two places share is no place.
    if (place.name) {
      const key = place.name.toLowerCase().trim();
      const known = byName.get(key);
      byName.set(key, known === undefined || (known && known.lat === at.lat && known.lng === at.lng) ? at : null);
    }
  }
  const found = (card: (typeof cards)[number]): Coords | null => {
    const link = card.place?.mapsUrl;
    const address = card.place?.address ?? card.address;
    return (link ? byLink.get(link) : undefined) ?? (address ? byAddress.get(addressKey(address)) : undefined) ?? null;
  };
  const placed = <R extends object>(item: R, at: Coords | null | undefined): R => (at ? { ...item, coords: at } : item);
  return {
    ...issue,
    ...(issue.happenings ? { happenings: cards.map((card) => (isCoords(card.coords) ? card : placed(card, found(card)))) } : {}),
    ...(issue.standing ? { standing: rows.map((row) => (isCoords(row.coords) || !row.venue ? row : placed(row, byName.get(row.venue.toLowerCase().trim())))) } : {}),
  };
}
