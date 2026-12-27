/**
 * The weekly question each engine is asked.
 *
 * `google/search` answered `ok` with zero results for four days in September
 * 2026, and the only reason anybody found out is that somebody happened to
 * look. The parse suite would have caught it the moment a fixture was
 * refreshed; nothing ever refreshed one. A chore in a document is the same
 * failure with an extra step, so the daemon asks.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { loadEngines, engineFor, engineIds } from "../src/engines/index.ts";
import {
  dueEngine,
  probeEngine,
  scheduleUnseen,
  verdictOf,
  linksIn,
  probeParams,
  said,
  PROBE_EVERY_MS,
} from "../src/schedule/engine-probe.ts";
import { failure, success } from "../src/consumers/googlong/envelope.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

await loadEngines();

let store: Store;
let registry: Registry;

function daemon(): Registry {
  return new Registry({
    config: parseConfig(configYaml()),
    store,
    version: "0.1.0",
    startedAt: new Date(),
    bindAddress: "127.0.0.1",
    port: 7700,
    quietFile: TEST_QUIET_FILE,
  });
}

const reads = () => success("google", { query: "x", page: 1, results: [{}], warnings: [] });
const broken = () => failure("parse_failed", "google: the page showed 7 results and none could be read");

beforeEach(() => {
  store = new Store(":memory:");
  registry = daemon();
});

describe("what it reads from an answer", () => {
  it("counts a parse failure, which is the thing it is looking for", () => {
    const v = verdictOf(broken());
    expect(v.ok).toBe(false);
    expect(v.detail).toContain("none could be read");
  });

  it("does not count a rate limit or a challenge as the engine being broken", () => {
    // The site having a bad day is not the parser being wrong, and a row
    // saying it is would be a false alarm every time a wall went up.
    for (const code of ["rate_limited", "challenge", "upstream", "timeout"] as const) {
      expect(verdictOf(failure(code, "not today")).ok, code).toBe(true);
    }
  });

  it("counts a successful answer as reading its page", () => {
    expect(verdictOf(reads()).ok).toBe(true);
  });
});

describe("whose turn it is", () => {
  it("schedules an engine it has never seen rather than asking it", () => {
    // The rule keep-alive and reset follow: starting the daemon is never the
    // reason traffic happens.
    const scheduled = scheduleUnseen(registry, Date.now());
    expect(scheduled.sort()).toEqual([...engineIds()].sort());
    expect(dueEngine(registry, Date.now())).toBeNull();
  });

  it("asks one a week later", () => {
    const now = Date.now();
    scheduleUnseen(registry, now);
    expect(dueEngine(registry, now + PROBE_EVERY_MS - 1000)).toBeNull();
    expect(dueEngine(registry, now + PROBE_EVERY_MS + 1000)).not.toBeNull();
  });

  it("names one at a time, so five engines are not five navigations at once", async () => {
    const now = Date.now();
    scheduleUnseen(registry, now);
    const later = now + PROBE_EVERY_MS + 1000;

    const first = dueEngine(registry, later)!;
    await probeEngine(registry, first, { run: async () => reads() }, later);
    const second = dueEngine(registry, later)!;

    expect(second).not.toBe(first);
  });
});

describe("an engine that stops reading its page", () => {
  it("opens a row that names the engine and what was seen", async () => {
    await probeEngine(registry, "google", { run: async () => broken() }, Date.now());

    const items = registry.status().attention.filter((a) => a.type === "engine");
    expect(items).toHaveLength(1);
    expect(items[0]!.id).toBe("engine:google");
    expect(items[0]!.detail).toContain("none could be read");
    expect(items[0]!.action).toBe("acknowledge");
  });

  /**
   * The thing that must not happen: an engine broken for a month producing a
   * fresh row every week that says nothing new.
   */
  it("keeps one row however many weeks it stays broken", async () => {
    const first = Date.now();
    await probeEngine(registry, "google", { run: async () => broken() }, first);
    await probeEngine(registry, "google", { run: async () => broken() }, first + PROBE_EVERY_MS);
    await probeEngine(registry, "google", { run: async () => broken() }, first + 2 * PROBE_EVERY_MS);

    const items = registry.status().attention.filter((a) => a.type === "engine");
    expect(items).toHaveLength(1);
    // And it has been open since the first failure, not since the last check.
    expect(items[0]!.since).toBe(new Date(first).toISOString());
  });

  it("closes the row when it reads its page again, and says so", async () => {
    await probeEngine(registry, "google", { run: async () => broken() }, Date.now());
    await probeEngine(registry, "google", { run: async () => reads() }, Date.now());

    expect(registry.status().attention.filter((a) => a.type === "engine")).toHaveLength(0);
    expect(registry.status().events.map((e) => e.type)).toContain("engine.recovered");
  });

  it("survives a restart, because the row is in the store", async () => {
    await probeEngine(registry, "google", { run: async () => broken() }, Date.now());
    expect(daemon().status().attention.filter((a) => a.type === "engine")).toHaveLength(1);
  });
});

describe("an engine whose site is walled", () => {
  it("is not asked, and the skip is said rather than passed over", async () => {
    registry.raiseChallenge({
      profile: "anon",
      kind: "captcha",
      url: "https://www.google.com/verify",
      reason: "a bot check",
      during: "session",
    });

    let asked = false;
    const outcome = await probeEngine(
      registry,
      "google",
      { run: async () => { asked = true; return reads(); } },
      Date.now(),
    );

    expect(asked).toBe(false);
    expect(outcome.state).toBe("skipped");
    expect(registry.status().events.map((e) => e.type)).toContain("engine.probe_skipped");
  });

  it("does not call a walled engine broken", async () => {
    registry.raiseChallenge({
      profile: "anon",
      kind: "captcha",
      url: "https://www.google.com/verify",
      reason: "a bot check",
      during: "session",
    });
    await probeEngine(registry, "google", { run: async () => reads() }, Date.now());

    // A wall is the site's doing, not the parser's.
    expect(registry.status().attention.filter((a) => a.type === "engine")).toHaveLength(0);
  });
});

describe("how it says what it found", () => {
  it("does not say the engine's name twice", () => {
    // parse_failed already opens with the engine, because the rule in
    // runEngine writes it there. Prefixing again reads as a slip, and output
    // nobody trusts is output nobody reads.
    expect(said("google", "google: the page showed 7 results and none could be read"))
      .toBe("google: the page showed 7 results and none could be read");
  });

  it("still names it when the detail does not", () => {
    expect(said("quodb", "skipped; captcha is open on quodb.com"))
      .toBe("quodb: skipped; captcha is open on quodb.com");
  });
});

/**
 * The third state, and the row that could never close.
 *
 * Google has published no result destinations since 8 September 2026. The
 * parser reads the page perfectly; the page has no links in it. The probe was
 * asking the way a caller without `accept_unlinked` asks, so it got
 * `parse_failed` and opened an attention row for a state we had chosen,
 * documented and built two routes around — a permanent row, which is how people
 * learn to scroll past the row that matters.
 *
 * Asking with the flag is not going blind to what broke, because the signal
 * moved: not whether the answer succeeded, but whether the results carry links.
 */
describe("readable, and publishing no links", () => {
  const linked = () =>
    success("google", { results: [{ url: "https://tailscale.com/docs/install/mac" }, { url: null }] });
  const linkless = () => success("google", { results: [{ url: null }, { url: null }] });

  it("reads the link state from the results, not from the warning about them", () => {
    // The warning is a sentence written for a person. A health decision that
    // depends on its wording breaks the day somebody improves it.
    expect(linksIn([{ url: null }, { url: null }])).toBe("none");
    expect(linksIn([{ url: null }, { url: "https://example.com/" }])).toBe("published");
  });

  it("says nothing about an engine whose results have no url field at all", () => {
    expect(linksIn([{ title: "a" }])).toBeNull();
    expect(linksIn([])).toBeNull();
  });

  it("is not broken, and raises no attention row", async () => {
    const outcome = await probeEngine(registry, "google", { run: async () => linkless() });
    expect(outcome.state).toBe("no_links");
    expect(store.engineHealth("google")!.ok).toBe(true);
    expect(store.engineHealth("google")!.broken_since).toBeNull();
    expect(store.engineHealth("google")!.links).toBe("none");
    expect(registry.status().attention.some((item) => item.id === "engine:google")).toBe(false);
  });

  it("clears itself the day the site starts publishing links again", async () => {
    await probeEngine(registry, "google", { run: async () => linkless() });
    const outcome = await probeEngine(registry, "google", { run: async () => linked() });
    expect(outcome.state).toBe("ok");
    expect(store.engineHealth("google")!.links).toBe("published");
  });

  /**
   * Said once each, not every week. Not a warning and not an attention row —
   * the owner cannot do anything about a site that stops publishing links.
   * It is in the log so the day it changes is findable, which is the thing
   * nobody could do for 8 September.
   */
  it("records the transition in both directions, once", async () => {
    const types = () => store.recentEvents(50).map((e) => e.type);
    await probeEngine(registry, "google", { run: async () => linked() });
    await probeEngine(registry, "google", { run: async () => linkless() });
    expect(types()).toContain("engine.links_gone");

    const before = types().filter((t) => t === "engine.links_gone").length;
    await probeEngine(registry, "google", { run: async () => linkless() });
    expect(types().filter((t) => t === "engine.links_gone").length).toBe(before);

    await probeEngine(registry, "google", { run: async () => linked() });
    expect(types()).toContain("engine.links_back");
  });

  it("says nothing on the first check, having nothing to compare against", async () => {
    await probeEngine(registry, "google", { run: async () => linkless() });
    expect(store.recentEvents(50).map((e) => e.type)).not.toContain("engine.links_gone");
  });

  it("still calls an unreadable page broken, which is what the probe is for", async () => {
    const outcome = await probeEngine(registry, "google", { run: async () => broken() });
    expect(outcome.state).toBe("broken");
    expect(store.engineHealth("google")!.broken_since).not.toBeNull();
  });

  /**
   * A check we chose not to make says nothing about links either. Carrying the
   * previous answer forward is the same rule `broken_since` follows.
   */
  it("leaves the link state alone when the site is walled", async () => {
    await probeEngine(registry, "google", { run: async () => linkless() });
    registry.raiseChallenge({
      profile: "anon",
      kind: "captcha",
      url: "https://www.google.com/sorry/index",
      reason: "a bot check",
      during: "session",
    });
    const outcome = await probeEngine(registry, "google", {
      run: async () => {
        throw new Error("the probe asked a walled site");
      },
    });
    expect(outcome.state).toBe("skipped");
    expect(store.engineHealth("google")!.links).toBe("none");
  });
});

describe("what the probe asks for", () => {
  /**
   * The recipe is asked whether it takes the flag rather than a list being kept
   * in the probe, because `validate` is where an engine already declares what
   * it accepts and a second list is a second thing to forget.
   */
  it("asks google to accept linkless results, since that is what google has", () => {
    expect(probeParams(engineFor("google")!)).toEqual({ accept_unlinked: "true" });
    expect(probeParams(engineFor("google_videos")!)).toEqual({ accept_unlinked: "true" });
  });

  it("asks an engine that does not take the flag for nothing", () => {
    for (const id of engineIds().filter((e) => !e.startsWith("google"))) {
      expect(probeParams(engineFor(id)!), id).toEqual({});
    }
  });

  it("asks for nothing from a recipe with no validate at all", () => {
    expect(probeParams({})).toEqual({});
  });
});

/**
 * The migration's own rule: a verdict recorded under the old question is not an
 * answer to the new one.
 */
describe("a broken row from before the question changed", () => {
  it("is made due again, and a healthy one is left alone", () => {
    const fresh = new Date().toISOString();
    store.setEngineHealth({
      engine: "google",
      checked_at: fresh,
      ok: false,
      detail: "the page showed 7 results and none could be read",
      broken_since: fresh,
      links: null,
    });
    store.setEngineHealth({
      engine: "quodb",
      checked_at: fresh,
      ok: true,
      detail: "reads its results page",
      broken_since: null,
      links: "published",
    });

    // What migration 013 does, run against a store that already has rows.
    const migrated = new Store(":memory:");
    for (const row of store.allEngineHealth()) migrated.setEngineHealth(row);
    migrated.makeBrokenEnginesDue();

    expect(migrated.engineHealth("google")!.checked_at).toBe("1970-01-01T00:00:00.000Z");
    expect(migrated.engineHealth("quodb")!.checked_at).toBe(fresh);
    // Every other registered engine checked just now, so the question is only
    // whether the broken one is due. An engine with no row is due too, and
    // dueEngine answers in alphabetical order: this held only while "google"
    // sorted first, until "assessor_lookup_md" arrived on 29 September 2026.
    for (const id of engineIds()) {
      if (id === "google" || id === "quodb") continue;
      migrated.setEngineHealth({ engine: id, checked_at: fresh, ok: true, detail: "checked", broken_since: null, links: null });
    }
    expect(dueEngine(daemonOver(migrated), Date.now())).toBe("google");
  });
});

/** A registry over a given store, for the migration test above. */
function daemonOver(over: Store): Registry {
  return new Registry({
    config: parseConfig(configYaml()),
    store: over,
    version: "0.1.0",
    startedAt: new Date(),
    bindAddress: "127.0.0.1",
    port: 7700,
    quietFile: TEST_QUIET_FILE,
  });
}

/**
 * A check that did not happen is not evidence either way.
 *
 * Seen live two minutes after a restart: migration 013 made `google` due, the
 * tick probed it while Chrome was still starting, the answer was `upstream`,
 * and the row cleared a real `broken_since` and announced `engine.recovered`
 * for an engine nobody had asked anything. The path was always there — any
 * broken engine whose weekly probe hit a transient error would have
 * "recovered" — and being made due is what fired it in seconds rather than in
 * a week.
 */
describe("an answer that says nothing about the parser", () => {
  const brokenRow = () => {
    const when = new Date(Date.now() - 86_400_000).toISOString();
    store.setEngineHealth({
      engine: "google",
      checked_at: when,
      ok: false,
      detail: "the page showed 7 results and none could be read",
      broken_since: when,
      links: null,
    });
    return when;
  };

  for (const code of ["upstream", "rate_limited", "challenge", "timeout"] as const) {
    it(`does not let a ${code} close a row it never tested`, async () => {
      const since = brokenRow();
      const outcome = await probeEngine(registry, "google", {
        run: async () => failure(code, "the anon profile is not running"),
      });

      expect(outcome.state).toBe("skipped");
      const health = store.engineHealth("google")!;
      expect(health.ok).toBe(false);
      expect(health.broken_since).toBe(since);
      expect(store.recentEvents(50).map((e) => e.type)).not.toContain("engine.recovered");
    });
  }

  it("leaves what was known about links alone as well", async () => {
    store.setEngineHealth({
      engine: "google",
      checked_at: new Date(Date.now() - 86_400_000).toISOString(),
      ok: true,
      detail: "reads its results page; the site is publishing no links",
      broken_since: null,
      links: "none",
    });
    await probeEngine(registry, "google", { run: async () => failure("upstream", "down") });
    expect(store.engineHealth("google")!.links).toBe("none");
  });

  /**
   * The clock still moves. The alternative is retrying every tick — one
   * navigation a minute at a site that is already having a bad day, which is
   * the opposite of politeness.
   */
  it("still counts as this week's attempt, so a bad day is not a retry storm", async () => {
    brokenRow();
    const at = Date.now();
    await probeEngine(registry, "google", { run: async () => failure("upstream", "down") }, at);
    expect(store.engineHealth("google")!.checked_at).toBe(new Date(at).toISOString());
    expect(dueEngine(registry, at)).not.toBe("google");
  });

  it("says so in the log rather than passing over it silently", async () => {
    brokenRow();
    await probeEngine(registry, "google", { run: async () => failure("upstream", "down") });
    const last = store.recentEvents(50)[0]!;
    expect(last.type).toBe("engine.probe_skipped");
    expect(last.msg).toContain("not checked: upstream");
  });

  it("still lets a real read close a real row", async () => {
    brokenRow();
    const outcome = await probeEngine(registry, "google", {
      run: async () => success("google", { results: [{ url: "https://example.com/" }] }),
    });
    expect(outcome.state).toBe("ok");
    expect(store.engineHealth("google")!.broken_since).toBeNull();
    expect(store.recentEvents(50).map((e) => e.type)).toContain("engine.recovered");
  });
});

describe("a probe whose run throws, as a tab that will not open", () => {
  it("says nothing about the engine and is not tried again until it is next due", async () => {
    const now = Date.now();
    const outcome = await probeEngine(registry, "google", { run: async () => Promise.reject(new Error("Chrome did not open a background tab\n  call log")) }, now);
    expect(outcome.state).toBe("skipped");
    expect(outcome.detail).toContain("Chrome did not open a background tab");
    expect(outcome.detail).not.toContain("call log");
    expect(registry.store.engineHealth("google")).toMatchObject({ ok: true, checked_at: new Date(now).toISOString() });
  });
});
