/**
 * Google web results, contract section 4.2, as an engine recipe.
 *
 * The parser lives in src/consumers/googlong/parse.ts because it was written
 * for the section 4.2 route before section 4.7 made engines a thing; it is the
 * same parser either way and there is no reason to have two.
 *
 * Google is the anonymous profile's alone — section 5, and the class boundary
 * enforces it whether or not this recipe says so. It says so anyway, because a
 * recipe that names its profile is a recipe you can read.
 */
import { SEARCH_PARSER } from "../consumers/googlong/parse.ts";
import { registerEngine, type EngineRecipe, type EngineSnapshot, type EngineWall } from "./index.ts";

/** Google's own refusal pages, told apart from a page we failed to parse. */
export function googleWall(snapshot: EngineSnapshot): EngineWall | null {
  const text = `${snapshot.title} ${snapshot.text}`;
  if (/unusual traffic|not a robot|recaptcha/i.test(text) || /\/sorry\//.test(snapshot.url)) {
    return {
      code: "challenge",
      message: "Google served an unusual-traffic interstitial",
      retryAfterSec: 900,
    };
  }
  /**
   * "Verifying your request — You'll be able to continue in a few seconds.
   * Don't refresh this page." Seen first on 5 October 2026 (11:03Z, anon): a
   * Google Search page, status 200, with the search box and no results
   * container, which went to googlong as `parse_failed` — markup drift — when
   * it is Google checking the request. It clears itself in the page's own
   * script; this engine does not wait it out or press its Continue (that is
   * passing a bot check, whatever it looks like), and does not ask again at
   * once. It is a wall, with the unusual-traffic page's wait.
   */
  if (/verifying your request/i.test(text) && /continue in a few seconds|don.t refresh this page/i.test(text)) {
    return {
      code: "challenge",
      message: "Google served a \"Verifying your request\" check instead of results",
      retryAfterSec: 900,
    };
  }
  if (/before you continue|consent\.google\./i.test(`${text} ${snapshot.url}`)) {
    return { code: "consent", message: "Google served a consent wall" };
  }
  return null;
}

/** Section 4.2: page N is start=(N-1)*10. `num` is not part of the contract. */
export function googleSearchUrl(base: string, request: { q: string; page: number; gl?: string; hl?: string }): string {
  const url = new URL(base);
  url.searchParams.set("q", request.q);
  if (request.page > 1) url.searchParams.set("start", String((request.page - 1) * 10));
  if (request.gl) url.searchParams.set("gl", request.gl);
  if (request.hl) url.searchParams.set("hl", request.hl);
  return url.toString();
}

export const google: EngineRecipe = {
  id: "google",
  engine: "google",
  profile: "anon",
  describe: "Google web results",
  cadence: { minGapMs: 4000, jitterMs: 3000, perHour: 40, perDay: 300 },
  probe: "mac mini tailscale",
  url: (request) => googleSearchUrl("https://www.google.com/search", request),
  params: ["accept_unlinked"],
  parser: SEARCH_PARSER,
  wall: googleWall,
  validate(params) {
    /**
     * One option, and it is about the shape of the answer rather than about
     * the search: `accept_unlinked` says the caller will take results the page
     * published no destination for. Off unless asked for, so nothing a
     * consumer sends today behaves differently.
     */
    const allowed = new Set(["accept_unlinked"]);
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(params)) {
      if (!allowed.has(key)) {
        throw new Error(
          `google does not take a "${key}" param; it takes accept_unlinked, and q, page, gl and hl in the body`,
        );
      }
      out[key] = String(value);
    }
    return out;
  },
};

registerEngine(google);
