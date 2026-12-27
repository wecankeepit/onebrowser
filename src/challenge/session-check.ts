/**
 * Card IS1 (23 December 2026): scholar.archive.org's "Session Verification" page, named as a bot check without a wall.
 *
 * The page is served in place with status 200: a form named `challenge` whose action ends `/_challenge`, four hidden fields and a script that works
 * out a proof of work in the page itself. Until now nothing recognised it and `ia_scholar` answered `parse_failed`, which googlong alerts on as markup
 * drift. It is a bot check, and the daemon does not answer it, wait for it, reload or post it.
 *
 * **It is not a wall.** The classifier does not know it (so `hasCaptchaFrame` is unchanged and the ALTCHA page's row, breaker sighting and phone are
 * exactly as they were): no challenge row, no breaker count, no notice, no hold document that the other node would adopt, and so nothing of
 * archive.org's other hosts or of the `anon` profile is stopped by it. What it does is rest one host: `scholar.archive.org`. The engine's own
 * `wall()` begins it; that and the anonymous `fetch` (which starts none) say `challenge` with the seconds left, and `ia_scholar` is refused without opening the site until they end:
 * an hour after the first sighting, six hours after the next, then a day for as long as it goes on. A request that finds results clears the rest.
 *
 * Kept in memory, per registry: a restart forgets it, and the first request after one walks in once more (no row and no count, so it costs the
 * site one visit and us nothing else). Nothing is written to the store.
 */
import type { Registry } from "../registry/index.ts";
import { failure, type Envelope } from "../consumers/googlong/envelope.ts";
import type { EngineWall } from "../engines/index.ts";
import { frameAttributes } from "./classify.ts";

/** The one host this rests. */
export const SESSION_CHECK_HOST = "scholar.archive.org";

/** The rest after the first, the second and every later sighting, in seconds. */
export const SESSION_REST_SEC = [3_600, 21_600, 86_400] as const;

/** Whether the page is the check: a form named `challenge` whose action's path ends `/_challenge`, read off one tag (the title is prose and may change). */
export function hasChallengeForm(html: string): boolean {
  for (const tag of html.match(/<form\b[^>]*>/gi) ?? []) {
    const attributes = frameAttributes(tag);
    if ((attributes.get("name") ?? "").trim().toLowerCase() !== "challenge") continue;
    const action = (attributes.get("action") ?? "").trim().split(/[?#]/)[0]!;
    if (/\/_challenge\/?$/i.test(action)) return true;
  }
  return false;
}

/** The host a URL is on, lowercased, or null when it is not a URL. */
export function hostOfUrl(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

export class SessionRest {
  readonly #now: () => number;
  readonly #hosts = new Map<string, { sightings: number; until: number }>();

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  /** The check was seen on `host`: the rest begins (or lengthens). Returns the seconds it lasts. */
  met(host: string): number {
    const sightings = (this.#hosts.get(host)?.sightings ?? 0) + 1;
    const seconds = SESSION_REST_SEC[Math.min(sightings, SESSION_REST_SEC.length) - 1]!;
    this.#hosts.set(host, { sightings, until: this.#now() + seconds * 1000 });
    return seconds;
  }

  /** Seconds of rest left on `host`, or null when it may be asked. After the end one request goes through; if it meets the check the next rest is longer. */
  left(host: string): number | null {
    const state = this.#hosts.get(host);
    if (!state) return null;
    const ms = state.until - this.#now();
    return ms > 0 ? Math.ceil(ms / 1000) : null;
  }

  /** A page of the host's own was read: the memory goes. */
  clear(host: string): void {
    this.#hosts.delete(host);
  }
}

const rests = new WeakMap<object, SessionRest>();

/** The registry's one rest, made on first use. */
export function sessionRest(registry: Registry): SessionRest {
  let rest = rests.get(registry);
  if (!rest) {
    rest = new SessionRest();
    rests.set(registry, rest);
  }
  return rest;
}

/** The words of an answer for a resting host. */
export function sessionRestWords(host: string, seconds: number): string {
  const hours = seconds >= 86_400 ? "a day" : seconds >= 3_600 ? `${Math.round(seconds / 3_600)} h` : `${Math.max(1, Math.round(seconds / 60))} min`;
  return `${host} shows a bot check (its "Session Verification" page); not asked again for ${hours}`;
}

/**
 * The refusal for a URL on a host that is resting, or null: no visit, the seconds left. The engine route and the anonymous `fetch` both ask it before
 * anything is opened; a fetch that went to the site during a rest would visit it again and make the rest longer. Other hosts are never refused.
 */
export function sessionRestRefusal(registry: Registry, url: string): Envelope | null {
  const host = hostOfUrl(url);
  const left = host ? sessionRest(registry).left(host) : null;
  return host && left !== null ? failure("challenge", sessionRestWords(host, left), left) : null;
}

/**
 * The engine's answer for the page it has just met: the rest begins and `challenge` carries its seconds. **Never the page**: the check carries this
 * machine's own address in its hidden `ip` field, so the answer takes no `raw` whatever the caller asked (it is not given the page to hand on).
 */
export function sessionCheckAnswer(registry: Registry, wall: EngineWall, host: string): Envelope {
  const seconds = sessionRest(registry).met(host);
  return failure(wall.code, `${wall.message}; ${sessionRestWords(host, seconds)}`, seconds);
}
