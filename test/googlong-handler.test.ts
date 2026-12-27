/**
 * The handler: a request document in, an envelope out, with the cache in
 * between. Driven without Firestore and without a browser, because the routing,
 * the caching and the refusals are decisions rather than network calls.
 */
import { describe, expect, it } from "vitest";
import { pino } from "pino";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { loadEngines } from "../src/engines/index.ts";
import { makeHandler, CACHE_TTL_MS } from "../src/consumers/googlong/index.ts";
import { episodeUrlFrom, EPISODE_CACHE_MS } from "../src/consumers/googlong/episode.ts";
import { ROUTE_BUDGET_MS } from "../src/consumers/googlong/worker.ts";
import { cacheKey } from "../src/consumers/googlong/routes.ts";
import { success } from "../src/consumers/googlong/envelope.ts";
import type { RequestDocument } from "../src/consumers/googlong/requests.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

await loadEngines();
const logger = pino({ level: "silent" });

function build() {
  const config = parseConfig(yaml(baseConfig()));
  const registry = new Registry({
    config,
    store: new Store(":memory:"),
    version: "0.1.0",
    startedAt: new Date(),
    bindAddress: "127.0.0.1",
    port: 7700,
    quietFile: TEST_QUIET_FILE,
  });
  return { registry, handle: makeHandler({ registry, config, logger, version: "1.1.0" }) };
}

const ask = (route: string, body: Record<string, unknown> = {}): RequestDocument => ({
  id: `r-${Math.random()}`,
  route,
  body,
  status: "working",
  createdAt: new Date().toISOString(),
  deadlineAt: new Date(Date.now() + 10_000).toISOString(),
});

describe("the health route", () => {
  it("answers without touching a browser, and lists the engines", async () => {
    const { handle } = build();
    const answer = (await handle(ask("health"))) as unknown as Record<string, unknown>;

    expect(answer["ok"]).toBe(true);
    expect(answer["version"]).toBe("1.1.0");
    expect(Object.keys(answer["engines"] as object)).toContain("ia_scholar");
  });
});

describe("routes this daemon does not serve", () => {
  it("says not_found rather than pretending", async () => {
    const { handle } = build();
    for (const route of ["captions", "tapesearch/search", "nonsense"]) {
      expect(await handle(ask(route, { q: "x" })), route).toMatchObject({
        ok: false,
        error: { code: "not_found" },
      });
    }
  });

  it("serves tapesearch/episode now, and refuses a bad body as bad_request", async () => {
    // It used to be in the list above. A route that exists and was asked
    // wrongly is a different answer from a route that does not exist, and a
    // consumer acts differently on each.
    const { handle } = build();
    expect(await handle(ask("tapesearch/episode", { q: "x" }))).toMatchObject({
      ok: false,
      error: { code: "bad_request" },
    });
  });
});

describe("bad requests", () => {
  it("are refused before anything opens a browser", async () => {
    const { handle } = build();
    expect(await handle(ask("search", {}))).toMatchObject({
      ok: false,
      error: { code: "bad_request" },
    });
    expect(await handle(ask("engine", { engine: "altavista", q: "x" }))).toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
  });
});

/**
 * A caller's own limit on the cache, M29. node2bio's visitor check takes two
 * captures an hour apart and compares them; the 24 hour cache handed it the
 * same bytes twice. `maxAge` is how old an answer may be for this ask.
 */
describe("maxAge, how old a cached answer may be for this ask", () => {
  const stored = (registry: Registry, body: Record<string, unknown>, ageMs: number) =>
    registry.store.cacheResponse(
      cacheKey("search", body),
      "search",
      success("google", { results: [{ position: 1 }] }),
      CACHE_TTL_MS,
      new Date(Date.now() - ageMs),
    );

  it("serves an answer young enough, flagged as cached", async () => {
    const { registry, handle } = build();
    stored(registry, { q: "semicolons", page: 1 }, 30_000);
    const answer = (await handle(ask("search", { q: "semicolons", page: 1, maxAge: 3600 }))) as { cached?: boolean };
    expect(answer.cached).toBe(true);
  });

  it("does not serve one older than asked, and maxAge: 0 never serves one", async () => {
    const { registry, handle } = build();
    stored(registry, { q: "semicolons", page: 1 }, 2 * 3600_000);
    for (const maxAge of [3600, 0]) {
      // No browser here, so a miss gets as far as the engine and no further:
      // what matters is that it was not the cached answer.
      const answer = (await handle(ask("search", { q: "semicolons", page: 1, maxAge }))) as { cached?: boolean };
      expect(answer.cached, `maxAge ${maxAge}`).not.toBe(true);
    }
  });

  it("is not part of which answer is meant: the key ignores it", () => {
    expect(cacheKey("search", { q: "x", page: 1, maxAge: 0 })).toBe(cacheKey("search", { q: "x", page: 1 }));
  });

  it("refuses a value that is not a number of seconds, 0 or more, on the engine routes and on fetch", async () => {
    const { handle } = build();
    for (const maxAge of [-1, "60", null, Number.NaN, Infinity]) {
      expect(await handle(ask("search", { q: "x", maxAge })), String(maxAge)).toMatchObject({
        ok: false,
        error: { code: "bad_request" },
      });
      expect(await handle(ask("fetch", { url: "https://example.org/", profile: "anonymous", maxAge })), `fetch ${maxAge}`).toMatchObject({
        ok: false,
        error: { code: "bad_request" },
      });
    }
  });
});

describe("the 24 hour cache, contract section 2", () => {
  it("serves a stored answer and flags it as cached", async () => {
    const { registry, handle } = build();
    const body = { q: "semicolons", page: 1 };
    registry.store.cacheResponse(
      cacheKey("search", body),
      "search",
      success("google", { query: "semicolons", results: [{ position: 1 }] }),
      CACHE_TTL_MS,
    );

    const answer = (await handle(ask("search", body))) as { ok: boolean; cached: boolean; results: unknown[] };

    expect(answer.ok).toBe(true);
    // The flag is informational, and it is the honest thing to send: googlong
    // should be able to tell a fresh page from one this daemon kept.
    expect(answer.cached).toBe(true);
    expect(answer.results).toHaveLength(1);
  });

  it("does not serve a cached answer when raw was asked for", async () => {
    const { registry, handle } = build();
    const body = { q: "semicolons", raw: true };
    registry.store.cacheResponse(
      cacheKey("search", body),
      "search",
      success("google", { results: [{ position: 1 }] }),
      CACHE_TTL_MS,
    );

    // raw is the escape hatch while a parse failure is being fixed, so it must
    // show the page as it is now. With no browser running this fails upstream,
    // which is the proof it did not come from the cache.
    expect(await handle(ask("search", body))).toMatchObject({
      ok: false,
      error: { code: "upstream" },
    });
  });

  it("does not serve one that has expired", async () => {
    const { registry, handle } = build();
    const body = { q: "old", page: 1 };
    registry.store.cacheResponse(
      cacheKey("search", body),
      "search",
      success("google", { results: [] }),
      -1000,
    );

    expect(await handle(ask("search", body))).toMatchObject({ ok: false });
  });
});

describe("with no browser running", () => {
  it("says upstream rather than hanging or throwing", async () => {
    const { handle } = build();
    expect(await handle(ask("search", { q: "x" }))).toMatchObject({
      ok: false,
      error: { code: "upstream" },
    });
  });
});

/**
 * The episode route, contract section 4.5.
 *
 * Its request is validated without a browser, which is where every wrong body a
 * consumer can send gets its answer.
 */
describe("what a tapesearch/episode request has to be", () => {
  it("takes a URL and strips the query and fragment", () => {
    // The search results link with ?h=<query>#:~:text=<passage> so the episode
    // page can scroll to the match. googlong will pass those straight through.
    expect(
      episodeUrlFrom({
        url: "https://www.tapesearch.com/episode/a-slug/abc123DEF?h=bach#:~:text=x",
      }),
    ).toBe("https://www.tapesearch.com/episode/a-slug/abc123DEF");
  });

  it("takes an episode id on its own", () => {
    const url = episodeUrlFrom({ episodeId: "4msynU62ALiFuogsj6StP9" });
    expect(String(url)).toContain("/episode/");
    expect(String(url)).toContain("4msynU62ALiFuogsj6StP9");
  });

  it("refuses a URL on another site, naming the reason", () => {
    // Section 7 would refuse it anyway; saying so here means the consumer hears
    // "that is not an episode" rather than an upstream failure.
    const out = episodeUrlFrom({ url: "https://example.com/episode/x/y" }) as {
      error: { code: string; message: string };
    };
    expect(out.error.code).toBe("bad_request");
    expect(out.error.message).toContain("tapesearch.com");
  });

  it("refuses a tapesearch URL that is not an episode", () => {
    const out = episodeUrlFrom({ url: "https://www.tapesearch.com/search?query=x" }) as {
      error: { code: string };
    };
    expect(out.error.code).toBe("bad_request");
  });

  it("refuses a body with neither", () => {
    const out = episodeUrlFrom({}) as { error: { code: string; message: string } };
    expect(out.error.code).toBe("bad_request");
    expect(out.error.message).toContain("episodeId");
  });

  it("refuses an id that is not one, rather than building a URL from it", () => {
    for (const episodeId of ["", "../../etc", "short", "a b c"]) {
      const out = episodeUrlFrom({ episodeId }) as { error?: { code: string } };
      expect(out.error?.code, episodeId).toBe("bad_request");
    }
  });

  it("caches a transcript for thirty days, not a day", () => {
    // A transcript of something already broadcast does not change, and the
    // page is fifteen seconds of work.
    expect(EPISODE_CACHE_MS).toBe(30 * 24 * 3_600_000);
    expect(EPISODE_CACHE_MS).toBeGreaterThan(CACHE_TTL_MS);
  });

  it("has the budget section 1.2 gives it", () => {
    expect(ROUTE_BUDGET_MS["tapesearch/episode"]).toBe(15_000);
  });
});

/**
 * Work that finishes after its answer has gone.
 *
 * googlong saw three engine requests time out at the full budget and the fourth
 * succeed. The three navigations that ran past their deadline still finished
 * and still cached — a promise cannot be cancelled — so the fourth may have
 * been served from that rather than from the site warming up. Nothing recorded
 * it either way, which is the part worth fixing.
 */
describe("a result that arrives after the answer", () => {
  it("says so, and says the retry will be a hit", async () => {
    const { registry, handle } = build();
    const controller = new AbortController();
    controller.abort();

    await handle(ask("health"), controller.signal);

    const late = registry.status().events!.find((e) => e.type === "consumer.late_result");
    expect(late).toBeDefined();
    expect(late!.msg).toContain("after its budget ran out");
    // A health request running past two seconds does not mean a slow site; it
    // means the daemon itself was wedged.
    expect(late!.msg).toContain("health");
  });

  it("says nothing when the work was in time", async () => {
    const { registry, handle } = build();
    await handle(ask("health"), new AbortController().signal);
    expect(registry.status().events!.some((e) => e.type === "consumer.late_result")).toBe(false);
  });
});
