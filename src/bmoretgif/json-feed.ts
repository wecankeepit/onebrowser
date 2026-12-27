import { USER_AGENT } from "../feeds/poll.ts";
import { registrableOf } from "../policy/resolve.ts";
import { utcToLocal, type CalendarEvent, type Recurrence } from "./ics.ts";
import { inCityBoundary, stateOf } from "./places.ts";
import { siteOf, type BmoretgifSource } from "./sources.ts";
import type { Weekend } from "./weekend.ts";

export const JSON_FEED_TIMEOUT_MS = 30_000;
/** Measured at 2,782,221 bytes for 1,801 events; room to grow. */
export const JSON_FEED_MAX_BYTES = 5_000_000;

/** The feed's events, as it answers them: an array, or the first array an object holds. */
export async function fetchJsonEvents(url: string, fetchImpl: typeof fetch = fetch): Promise<unknown[]> {
  const response = await fetchImpl(url, {
    headers: { "user-agent": USER_AGENT, accept: "application/json" },
    credentials: "omit",
    signal: AbortSignal.timeout(JSON_FEED_TIMEOUT_MS),
    redirect: "error",
  });
  if (!response.ok) throw new Error(`the feed answered HTTP ${response.status}`);
  const text = await response.text();
  if (text.length > JSON_FEED_MAX_BYTES) throw new Error(`the feed is larger than ${JSON_FEED_MAX_BYTES} bytes`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("the feed's answer is not JSON");
  }
  const events = Array.isArray(parsed) ? parsed : parsed && typeof parsed === "object" ? Object.values(parsed).find(Array.isArray) : undefined;
  if (!events) throw new Error("the feed's answer holds no list of events");
  return events;
}

/** The hosts the block's other sources read: their sites and homes (a calendar's or a newsletter's home only, its url a platform's). */
export function hostsReadElsewhere(sources: readonly Pick<BmoretgifSource, "id" | "kind" | "url" | "home">[], self: string): Set<string> {
  const hosts = new Set<string>();
  for (const source of sources) {
    if (source.id === self) continue;
    const pages = [source.home, ...(source.kind === "page" || source.kind === "article-list" || source.kind === "rss" ? [siteOf(source)] : [])];
    for (const page of pages) {
      const host = page ? registrableOf(page) : null;
      if (host) hosts.add(host);
    }
  }
  return hosts;
}

/**
 * What the pre-filters dropped, and the events not ACTIVE; and (the manager's rulings on run 50's Perth conference) a
 * span begun before the weekend that ends at its Friday's first minute or before, and an event with no point whose
 * address names another state.
 */
export interface JsonFeedDropped {
  outsideCity: number;
  readElsewhere: number;
  inactive: number;
  spanEndsBeforeWeekend: number;
  awayAddress: number;
}

/** What the feed held, what its weekend cut kept, and how many of those kept had no point (the manager's ruling on run 50). */
export interface JsonFeedRead {
  feed: number;
  weekend: number;
  noPoint: number;
}

/** A local wall time, "YYYY-MM-DDTHH:MM", of an ISO time with its offset; one without an offset is the local time as given. */
function localOf(value: unknown, timeZone: string): string | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(value)) return null;
  if (!/T\d{2}:\d{2}/.test(value)) return value.slice(0, 10);
  if (!/(Z|[+-]\d{2}:?\d{2})$/.test(value)) return value.slice(0, 16);
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : utcToLocal(at, timeZone);
}

/** The feed's repeat ({freq, byweekday}) as a calendar's (ics.ts's Recurrence); null for none it names. */
function recurrenceOf(value: unknown): Recurrence | null {
  const r = value as { freq?: unknown; byweekday?: unknown } | null;
  const freq = typeof r?.freq === "string" ? r.freq.toLowerCase() : "";
  if (freq === "monthly") return Array.isArray(r!.byweekday) && r!.byweekday.length > 0 ? "monthly-by-weekday" : "monthly";
  return freq === "daily" || freq === "weekly" || freq === "yearly" ? freq : null;
}

const text = (value: unknown, max: number) => (typeof value === "string" && value.trim() ? value.replace(/\s+/g, " ").trim().slice(0, max) : null);

/**
 * The feed's events on the weekend, as a calendar's: starting on its days, or begun before with time left on one of
 * them (Friday is the weekend's: a Tuesday-to-Friday 23:59 run is attendable on Friday; one ending at Friday 00:00 is
 * not); ACTIVE only; its point inside the
 * city, or none and no address in another state (a name alone goes to the place lookup, which takes no hit out of state
 * for it); not crawled from a host the block reads elsewhere.
 */
export function jsonEventsIn(items: readonly unknown[], weekend: Weekend, timeZone: string, readElsewhere: ReadonlySet<string>): { events: CalendarEvent[]; dropped: JsonFeedDropped; read: JsonFeedRead } {
  const days = [weekend.fri, weekend.sat, weekend.sun];
  const dropped: JsonFeedDropped = { outsideCity: 0, readElsewhere: 0, inactive: 0, spanEndsBeforeWeekend: 0, awayAddress: 0 };
  const read: JsonFeedRead = { feed: items.length, weekend: 0, noPoint: 0 };
  const events: CalendarEvent[] = [];
  for (const raw of items) {
    const item = raw as Record<string, unknown> | null;
    const title = text(item?.["name"], 200);
    const start = localOf(item?.["startDate"], timeZone);
    if (!item || !title || !start) continue;
    const endAt = localOf(item["endTime"] ?? item["endDate"], timeZone);
    const end = endAt && endAt >= start ? endAt : null;
    const startDay = start.slice(0, 10);
    if (!days.includes(startDay) && !(startDay < weekend.fri && end && end.slice(0, 10) >= weekend.fri)) continue;
    read.weekend++;
    if (startDay < weekend.fri && end!.length > 10 && end! <= `${weekend.fri}T00:00`) {
      dropped.spanEndsBeforeWeekend++;
      continue;
    }
    if (typeof item["status"] === "string" && item["status"].toUpperCase() !== "ACTIVE") {
      dropped.inactive++;
      continue;
    }
    const location = (item["location"] ?? {}) as Record<string, unknown>;
    const lat = location["latitude"], lon = location["longitude"];
    const pointed = typeof lat === "number" && typeof lon === "number";
    if (pointed && !inCityBoundary(lat, lon)) {
      dropped.outsideCity++;
      continue;
    }
    const stated = text(location["address"], 300);
    if (!pointed && (stateOf(stated) ?? "MD") !== "MD") {
      dropped.awayAddress++;
      continue;
    }
    const crawled = typeof item["source"] === "string" ? registrableOf(item["source"].replace(/^webcals?:\/\//i, "https://")) : null;
    if (crawled && readElsewhere.has(crawled)) {
      dropped.readElsewhere++;
      continue;
    }
    const venue = text(location["name"], 200);
    const address = stated;
    if (!pointed) read.noPoint++;
    const url = typeof item["url"] === "string" && /^https?:\/\//i.test(item["url"]) ? item["url"] : null;
    const recurs = recurrenceOf(item["recurrence"]);
    events.push({
      uid: text(item["id"], 200) ?? url ?? `${title} ${start}`,
      title,
      start,
      end,
      allDay: start.length === 10,
      location: [venue, address].filter(Boolean).join(", ") || null,
      venue,
      address,
      url,
      description: text(item["description"], 1_500),
      ...(recurs ? { recurs } : {}),
    });
  }
  return { events, dropped, read };
}
