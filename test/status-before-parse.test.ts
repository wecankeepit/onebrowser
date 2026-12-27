/**
 * What the server said, read before the page is parsed.
 *
 * On 12 September 2026 scholar.archive.org answered 503 and the engine route
 * reported `parse_failed` — "the results container was not where it should be",
 * which is the one thing that was certainly not true. The container was absent
 * because the page was an error page. googlong alerts on `parse_failed` as
 * markup drift, so a site being down was handed to them as our parser breaking.
 *
 * Found by §4.8 `fetch`, which reads the status, answering `upstream` on the
 * same URL in the same minute that the engine route answered `parse_failed`.
 * The `candidates` rule could not have caught it: an error page has no
 * candidates and falls through to `sawContainer === false`.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { statusFailure } from "../src/consumers/googlong/envelope.ts";
import { mayBeAnAnswer } from "../src/consumers/googlong/fetch.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const code = (envelope: unknown) => (envelope as { error?: { code?: string } })?.error?.code;

describe("an HTTP status on the main document", () => {
  it("is upstream when the site is down", () => {
    expect(code(statusFailure(503, "https://scholar.archive.org/search"))).toBe("upstream");
    expect(code(statusFailure(500, "https://e.org/"))).toBe("upstream");
    expect(code(statusFailure(502, "https://e.org/"))).toBe("upstream");
  });

  it("is not_found for 404 and for 410, which node2bio distinguishes", () => {
    expect(code(statusFailure(404, "https://e.org/x"))).toBe("not_found");
    // 410 is Gone, which is 404 with more conviction.
    expect(code(statusFailure(410, "https://e.org/x"))).toBe("not_found");
  });

  it("carries the status in the message, so the log says what happened", () => {
    const envelope = statusFailure(503, "https://scholar.archive.org/search") as {
      error: { message: string };
    };
    expect(envelope.error.message).toContain("503");
    expect(envelope.error.message).toContain("scholar.archive.org");
  });

  it("says nothing about a page the server served", () => {
    expect(statusFailure(200, "https://e.org/")).toBeNull();
    expect(statusFailure(301, "https://e.org/")).toBeNull();
    expect(statusFailure(399, "https://e.org/")).toBeNull();
    // Unknown is not an error: the caller carries on and reads the page.
    expect(statusFailure(null, "https://e.org/")).toBeNull();
  });

  it("is never parse_failed, which is the whole point", () => {
    for (const status of [400, 403, 404, 410, 429, 500, 502, 503, 504]) {
      expect(code(statusFailure(status, "https://e.org/")), String(status)).not.toBe("parse_failed");
    }
  });
});

describe("what retires an open wall", () => {
  let registry: Registry;

  const wall = () =>
    registry.raiseChallenge({
      profile: "anon",
      kind: "captcha",
      url: "https://scholar.archive.org/verify",
      reason: "a bot check",
      during: "session",
    });

  beforeEach(() => {
    registry = new Registry({
      config: parseConfig(configYaml()),
      store: new Store(":memory:"),
      version: "0.1.0",
      startedAt: new Date(),
      bindAddress: "127.0.0.1",
      port: 7700,
      quietFile: TEST_QUIET_FILE,
    });
  });

  /**
   * The 09:19 resolution: an eight-and-a-half-hour-old check retired because a
   * navigation "completed cleanly". It had returned 503. The site was down and
   * the wall was very likely still behind it.
   */
  it("is not a navigation the server refused", () => {
    wall();
    expect(registry.autoResolve("anon", "https://scholar.archive.org/search", 503)).toBeNull();
    expect(registry.store.openChallenges("anon")).toHaveLength(1);
  });

  it("is not a 404 either, however cleanly it loaded", () => {
    wall();
    expect(registry.autoResolve("anon", "https://scholar.archive.org/search", 404)).toBeNull();
    expect(registry.store.openChallenges("anon")).toHaveLength(1);
  });

  /**
   * The property the change could have broken, which is why it is here: a page
   * that really did load is still evidence the wall came down.
   */
  it("is a genuinely clean load, exactly as before", () => {
    const raised = wall();
    const resolved = registry.autoResolve("anon", "https://scholar.archive.org/search", 200);
    expect(resolved?.id).toBe(raised.id);
    expect(registry.store.openChallenges("anon")).toHaveLength(0);
  });

  it("is still a clean load when the status is unknown", () => {
    // Not knowing is not the same as knowing it failed, and this is what the
    // rule did before the status was passed at all.
    wall();
    expect(registry.autoResolve("anon", "https://scholar.archive.org/search", null)).not.toBeNull();
  });

  it("leaves another site's wall alone whatever the status", () => {
    wall();
    expect(registry.autoResolve("anon", "https://example.org/", 200)).toBeNull();
    expect(registry.store.openChallenges("anon")).toHaveLength(1);
  });
});

describe("a status a recipe declares as a possible answer", () => {
  it("is only the statuses the recipe lists", () => {
    expect(mayBeAnAnswer({ answersStatus: [404] }, 404)).toBe(true);
    expect(mayBeAnAnswer({ answersStatus: [404] }, 410)).toBe(false);
    expect(mayBeAnAnswer({ answersStatus: [404] }, 503)).toBe(false);
  });

  it("is nothing for a recipe that declares nothing, or a status nobody reported", () => {
    expect(mayBeAnAnswer({}, 404)).toBe(false);
    expect(mayBeAnAnswer({ answersStatus: [404] }, null)).toBe(false);
  });
});
