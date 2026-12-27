/**
 * The routes, contract section 4: what a request body has to look like, what
 * health reports, and the vocabulary the consumer sees.
 *
 * The translation between this daemon's words and the contract's is the part
 * worth pinning. "signed_in" is ours and "authenticated" is theirs; keeping the
 * mapping in one tested place is what stops the two drifting into each other.
 */
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { engineFor, loadEngines } from "../src/engines/index.ts";
import { documentFrom } from "../src/consumers/googlong/firestore.ts";
import {
  cacheKey,
  engineRequestFrom,
  engines,
  externalProfileName,
  authAsReported,
  externalProfileState,
  health,
} from "../src/consumers/googlong/routes.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";
import { bodyForRun, routeForRunBody } from "../src/api/server.ts";
import { NOT_PROBED, SEEN_NOT_CHECKED, scheduleUnseen } from "../src/schedule/engine-probe.ts";

await loadEngines();

function registry(): Registry {
  return new Registry({
    config: parseConfig(yaml(baseConfig())),
    store: new Store(":memory:"),
    version: "0.1.0",
    startedAt: new Date(),
    bindAddress: "127.0.0.1",
    port: 7700,
    quietFile: TEST_QUIET_FILE,
  });
}

describe("the vocabulary a consumer sees", () => {
  it("translates every internal profile state to section 4.1's word", () => {
    expect(externalProfileState("n/a")).toBe("ready");
    expect(externalProfileState("signed_in")).toBe("authenticated");
    expect(externalProfileState("login_required")).toBe("expired");
    expect(externalProfileState("unknown")).toBe("missing");
    expect(externalProfileState(undefined)).toBe("missing");
  });

  /**
   * **A sleeping profile is signed in, and health used to say it did not exist.**
   *
   * M21 stops a profile's Chrome to give the memory back and keeps its session;
   * the next request wakes it in about half a second. The keepalive record that
   * `auth` is read from is untouched by any of it. But health mapped every
   * non-running state to `missing`, which in §4.1 means *no such profile* — so
   * node2bio, whose rule is to decline a row whose profile is not ready, would
   * decline a signed-in `social:linkedin` because it was working as designed.
   *
   * Every Tier 1 row runs on `anonymous`, which sleeps by the same rule, so the
   * fault was never only about the `social:*` profiles.
   */
  it("keeps a sleeping profile's auth, and loses it for states that are not working", () => {
    expect(authAsReported("running", "signed_in")).toBe("signed_in");
    expect(authAsReported("sleeping", "signed_in")).toBe("signed_in");
    expect(authAsReported("sleeping", "n/a")).toBe("n/a");
    expect(authAsReported("sleeping", "login_required")).toBe("login_required");

    // Deliberately unchanged: a consumer should decline these, and each is a
    // profile that will not answer the next request.
    for (const state of ["stopped", "starting", "crashed", "resetting", "disabled"] as const) {
      expect(authAsReported(state, "signed_in"), state).toBe("unknown");
    }
  });

  it("calls anon what the contract calls it, and leaves other names alone", () => {
    expect(externalProfileName("anon")).toBe("anonymous");
    expect(externalProfileName("tapesearch")).toBe("tapesearch");
  });
});

describe("health", () => {
  it("reports the cadence this daemon actually enforces", () => {
    const document = health(registry(), "1.1.0");

    expect(document.ok).toBe(true);
    expect(document.version).toBe("1.1.0");
    // Cadence is configuration, reported, never negotiated by the consumer.
    expect(document.cadence.googleMinGapSec).toBe(4);
    expect(document.cadence.googlePerHour).toBe(40);
    expect(document.cadence.inFlight).toBe(1);
  });

  it("names the profiles the way the contract does", () => {
    const document = health(registry(), "1.1.0");
    expect(Object.keys(document.profiles)).toContain("anonymous");
    expect(document.breaker["anonymous"]).toBe("closed");
  });

  /**
   * The whole path, not just the mapping: a real sleeping profile through
   * `registry.status()` and out of `health()`, because the bug was in the join
   * between them rather than in either half.
   */
  it("reports a sleeping signed-in profile as authenticated, and says it is asleep", () => {
    const store = new Store(":memory:");
    store.setKeepalive({
      profile: "nytimes",
      mode: "interval",
      last_at: new Date().toISOString(),
      last_result: "ok",
      next_at: null,
      expires_at: null,
    });
    store.markSleeping("nytimes", "idle");
    const reg = new Registry({
      config: parseConfig(yaml(baseConfig())),
      store,
      version: "0.1.0",
      startedAt: new Date(),
      bindAddress: "127.0.0.1",
      port: 7700,
      quietFile: TEST_QUIET_FILE,
    });
    expect(reg.restoreSleeping(), "the harness did not actually put it to sleep").toContain("nytimes");

    const document = health(reg, "1.1.0");
    expect(
      document.profiles["nytimes"],
      "a signed-in profile that is merely asleep was reported as absent",
    ).toBe("authenticated");
    expect(document.asleep).toContain("nytimes");
    // And the sleep is not smuggled into the state word, which would make every
    // consumer learn a fifth one before any could use it.
    expect(Object.values(document.profiles)).not.toContain("asleep");
    store.close();
  });

  it("lists the engines with their profile, cadence and state", () => {
    const listed = engines(registry()) as Record<string, { profile: string; cadence: { minGapSec: number } }>;

    expect(Object.keys(listed).sort()).toEqual([
      "assessor_lookup_md",
      "court_search_md",
      "google",
      "google_images",
      "google_videos",
      "ia_scholar",
      "license_search_md_physicians",
      "obituary_findagrave",
      "obituary_legacy",
      "obituary_tributearchive",
      // M29's first name-keyed portal. Named rather than counted, on purpose:
      // a roster that says how many engines there are passes whichever engine
      // arrives, and adding one should be somebody's decision rather than
      // somebody's arithmetic.
      "people_familytreenow",
      "people_fastpeoplesearch",
      "people_truepeoplesearch",
      "property_blockshopper",
      "quodb",
      "reverse_image_bing",
      "reverse_image_yandex",
      "tapesearch",
    ]);
    expect(listed["google"]!.profile).toBe("anonymous");
    // Whether anything checks the parser, separately from "ready". Tier 3's
    // jurisdiction recipes declare no probe: they never run on their own.
    const probe = (id: string) => (listed[id] as unknown as { probe: string }).probe;
    expect(probe("google")).toBe("weekly");
    expect(probe("assessor_lookup_md")).toBe("none");
    expect(probe("license_search_md_physicians")).toBe("none");
    // The archive is asked less often than Google, and health says so.
    expect(listed["ia_scholar"]!.cadence.minGapSec).toBeGreaterThan(
      listed["google"]!.cadence.minGapSec,
    );

    /**
     * Tapesearch runs on its own signed-in profile, never the anonymous one.
     * A consumer reading health can see which engines depend on a session and
     * which do not, which is what tells it that an `auth_required` from this
     * one means something a person has to fix.
     */
    expect(listed["tapesearch"]!.profile).toBe("tapesearch");

    // quodb is asked more slowly than anything else here: a small site whose
    // tolerance is unknown, and twelve an hour is below what a person browsing
    // it would do.
    expect(listed["quodb"]!.cadence.minGapSec).toBe(15);
    expect(listed["quodb"]!.profile).toBe("anonymous");
    expect(listed["tapesearch"]!.cadence.minGapSec).toBeGreaterThan(
      listed["google"]!.cadence.minGapSec,
    );
  });
});

describe("what a request body has to be", () => {
  const ask = (route: string, body: Record<string, unknown>) => engineRequestFrom(route, body);

  it("routes search and videos to their engines without being told", () => {
    expect(ask("search", { q: "x" })).toMatchObject({ engineId: "google" });
    expect(ask("videos", { q: "x" })).toMatchObject({ engineId: "google_videos" });
  });

  it("takes the engine by name on the generic route", () => {
    expect(ask("engine", { engine: "ia_scholar", q: "x" })).toMatchObject({ engineId: "ia_scholar" });
  });

  it("says not_found for an engine it does not have, and lists what it does", () => {
    const answer = ask("engine", { engine: "altavista", q: "x" }) as { ok: false; error: { code: string; message: string } };
    expect(answer.error.code).toBe("not_found");
    expect(answer.error.message).toContain("ia_scholar");
  });

  it("refuses a body with no query", () => {
    for (const body of [{}, { q: "" }, { q: "   " }]) {
      expect(ask("search", body)).toMatchObject({ ok: false, error: { code: "bad_request" } });
    }
  });

  it("refuses a page that is not a page", () => {
    for (const page of [0, -1, 1.5, 999, "2"]) {
      expect(ask("search", { q: "x", page })).toMatchObject({
        ok: false,
        error: { code: "bad_request" },
      });
    }
    expect(ask("search", { q: "x", page: 3 })).toMatchObject({ request: { page: 3 } });
  });

  /**
   * Section 4.7: an unknown param is bad_request, so a consumer hears about a
   * typo rather than silently receiving unfiltered results.
   */
  it("refuses a param the engine does not know", () => {
    expect(ask("engine", { engine: "ia_scholar", q: "x", params: { nonsense: 1 } })).toMatchObject({
      ok: false,
      error: { code: "bad_request" },
    });
    expect(ask("engine", { engine: "ia_scholar", q: "x", params: { access: "oa" } })).toMatchObject({
      request: { params: { access: "oa" } },
    });
  });

  it("passes gl and hl through and drops anything else", () => {
    const answer = ask("search", { q: "x", gl: "us", hl: "en" }) as { request: { gl: string; hl: string } };
    expect(answer.request.gl).toBe("us");
    expect(answer.request.hl).toBe("en");
  });
});

describe("the cache key", () => {
  it("is the same for the same request written differently", () => {
    expect(cacheKey("search", { q: "x", page: 1 })).toBe(cacheKey("search", { page: 1, q: "x" }));
    // A field that is absent and one that is null are the same request.
    expect(cacheKey("search", { q: "x" })).toBe(cacheKey("search", { q: "x", gl: null }));
  });

  it("is different for a different route or a different query", () => {
    expect(cacheKey("search", { q: "x" })).not.toBe(cacheKey("videos", { q: "x" }));
    expect(cacheKey("search", { q: "x" })).not.toBe(cacheKey("search", { q: "y" }));
    expect(cacheKey("search", { q: "x", page: 1 })).not.toBe(cacheKey("search", { q: "x", page: 2 }));
  });
});

describe("per-engine pacing, section 4.7", () => {
  /**
   * Two engines on one profile must not share a queue. scholar.archive.org
   * wants one query every twelve seconds where Google is content with four,
   * and if they shared a pacer the archive would either be asked too fast or
   * would slow Google down to its own rate. Neither is right.
   */
  it("gives each engine on a profile its own queue", () => {
    const r = registry();
    const google = r.enginePacer("anon", "google", {
      min_interval_ms: 4000, jitter_ms: 0, max_per_hour: 40, max_per_day: 300,
    });
    const scholar = r.enginePacer("anon", "ia_scholar", {
      min_interval_ms: 12_000, jitter_ms: 0, max_per_hour: 20, max_per_day: 200,
    });

    expect(google).not.toBe(scholar);
    // And the same pair gets the same queue, rather than a fresh one each call.
    expect(r.enginePacer("anon", "google", {
      min_interval_ms: 4000, jitter_ms: 0, max_per_hour: 40, max_per_day: 300,
    })).toBe(google);
  });

  /**
   * Three levers since M16, not two, and all of them apply. The recipe says
   * what this engine was measured to tolerate; the site's limiter says what the
   * domain tolerates from everybody at once, which is what stops two engines on
   * one site adding up to more than that site should see; the profile's ceiling
   * is a runaway stop and no longer a politeness rule.
   */
  it("is one of three distinct levers on a request", () => {
    const r = registry();
    const perProfile = r.pacer("anon");
    const perEngine = r.enginePacer("anon", "google", {
      min_interval_ms: 4000, jitter_ms: 0, max_per_hour: 40, max_per_day: 300,
    });
    const perSite = r.domainPacer("anon", "https://www.google.com/search?q=x");

    expect(perEngine).not.toBe(perProfile);
    expect(perSite).not.toBe(perProfile);
    expect(perSite).not.toBe(perEngine);

    const levers = r.leversFor("anon", "https://www.google.com/search?q=x", {
      id: "google",
      pacing: { min_interval_ms: 4000, jitter_ms: 0, max_per_hour: 40, max_per_day: 300 },
    });
    expect(levers.map((l) => l.label)).toEqual(["google", "google.com", "anon"]);
    // The profile's pacer goes last: acquireAll orders the whole decision
    // through the final lever's queue, and that is the one every request on
    // this profile shares.
    expect(levers[2]!.pacer).toBe(perProfile);
  });

  it("puts two engines on one site behind that site's single limiter", () => {
    const r = registry();
    expect(r.domainPacer("anon", "https://www.google.com/search?q=x")).toBe(
      r.domainPacer("anon", "https://www.google.com/search?q=y&udm=7"),
    );
  });
});

/**
 * Section 4.7 puts recipe options in `params`. googlong sent them at the top
 * level first, so both shapes work while they migrate.
 */
describe("where recipe options arrive", () => {
  it("reads params, which is the shape the contract asks for", () => {
    const parsed = engineRequestFrom("engine", {
      engine: "tapesearch",
      q: "nina simone",
      params: { transcripts: true },
    }) as { request: { params: Record<string, string> } };
    expect(parsed.request.params).toEqual({ transcripts: "true" });
  });

  it("still reads the older top-level shape, quietly", () => {
    // A consumer migrating between two shapes we both agreed to is not doing
    // anything wrong and does not need a warning on every request.
    const parsed = engineRequestFrom("engine", {
      engine: "tapesearch",
      q: "nina simone",
      transcripts: true,
    }) as { request: { params: Record<string, string> } };
    expect(parsed.request.params).toEqual({ transcripts: "true" });
  });

  it("lets params win when a body carries both", () => {
    const parsed = engineRequestFrom("engine", {
      engine: "tapesearch",
      q: "x",
      transcripts: false,
      params: { transcripts: true },
    }) as { request: { params: Record<string, string> } };
    expect(parsed.request.params).toEqual({ transcripts: "true" });
  });

  it("still refuses a param the engine does not know, in either shape", () => {
    for (const body of [
      { engine: "tapesearch", q: "x", nonsense: 1 },
      { engine: "tapesearch", q: "x", params: { nonsense: 1 } },
    ]) {
      const out = engineRequestFrom("engine", body) as { error?: { code: string } };
      expect(out.error?.code, JSON.stringify(body)).toBe("bad_request");
    }
  });

  it("does not mistake an envelope field for a param", () => {
    const parsed = engineRequestFrom("engine", {
      engine: "google",
      q: "x",
      page: 2,
      gl: "us",
      hl: "en",
      raw: true,
    }) as { request: { params: Record<string, string>; page: number } };
    expect(parsed.request.params).toEqual({});
    expect(parsed.request.page).toBe(2);
  });

  it("says what each engine's budget is, so a consumer can confirm it", () => {
    const listed = engines(registry()) as Record<string, { budgetSec: number }>;
    expect(listed["tapesearch"]!.budgetSec).toBe(20);
    expect(listed["google"]!.budgetSec).toBe(10);
  });
});

/**
 * Running one request without the queue.
 *
 * Engine changes could not be verified end to end from this machine: the smoke
 * route writes a `health` request and nothing else, so the only ways to
 * exercise a real engine were to add a route or to wait for googlong to send
 * one. `params.exact` shipped broken behind exactly that gap — verified by
 * reasoning about the code that contained the bug.
 */
describe("the on-demand run route", () => {
  it("infers the engine route from a body that names an engine", () => {
    expect(routeForRunBody({ engine: "tapesearch", q: "x" })).toBe("engine");
  });

  it("treats a bare query as a web search", () => {
    expect(routeForRunBody({ q: "x" })).toBe("search");
  });

  it("takes an explicit route when one is given", () => {
    expect(routeForRunBody({ route: "videos", body: { q: "x" } })).toBe("videos");
  });

  it("unwraps a {route, body} payload, and takes a flat one as the body", () => {
    expect(bodyForRun({ route: "engine", body: { engine: "quodb", q: "x" } })).toEqual({
      engine: "quodb",
      q: "x",
    });
    expect(bodyForRun({ engine: "quodb", q: "x" })).toEqual({ engine: "quodb", q: "x" });
  });
});

/**
 * **A consuming project must not be able to silence a wall it hit.**
 *
 * `purpose: "investigation"` stops a challenge ringing the owner's phone,
 * which is right for reconnaissance the owner asked for and wrong for
 * anything else. The guard is that a Firestore request cannot carry the field
 * at all: `documentFrom` builds a request field by field rather than spreading
 * what it was sent, so a field it does not name cannot arrive.
 */
describe("what a consumer's request document may say", () => {
  it("cannot carry a purpose, however the document is shaped", () => {
    const sent = {
      route: "fetch",
      body: { url: "https://example.org/", purpose: "investigation" },
      status: "pending",
      createdAt: new Date().toISOString(),
      purpose: "investigation",
      detected_during: "investigation",
    };
    const document = documentFrom("req_1", sent as Record<string, unknown>);

    expect(document.purpose).toBeUndefined();
    expect(Object.keys(document)).not.toContain("detected_during");
    // The body survives as sent — it is the *document* field that is enumerated,
    // and the route reads the purpose from nowhere else.
    expect(document.body["purpose"]).toBe("investigation");
  });

  it("names every field it copies, which is what makes that true", () => {
    const document = documentFrom("req_2", {
      route: "search",
      body: { q: "x" },
      status: "pending",
      createdAt: new Date().toISOString(),
      somethingNew: "should not appear",
    } as Record<string, unknown>);
    expect(Object.keys(document).sort()).toEqual(
      ["body", "createdAt", "deadlineAt", "expireAt", "id", "route", "status"].sort(),
    );
  });
});

/**
 * The parser's half of health, 4 October 2026: `state` is the profile's, and
 * read `ready` for ia_scholar while every weekly probe since 19 September had
 * failed. Each engine now says its last real probe and whether it is broken.
 */
describe("health says what the probes found", () => {
  const withStore = () => {
    const store = new Store(":memory:");
    const reg = new Registry({
      config: parseConfig(yaml(baseConfig())),
      store,
      version: "0.1.0",
      startedAt: new Date(),
      bindAddress: "127.0.0.1",
      port: 7700,
      quietFile: TEST_QUIET_FILE,
    });
    return { store, reg };
  };
  type Listed = Record<string, { state: string; probe: string; last_probe: unknown; broken_since: unknown }>;

  it("names a broken engine's last probe and when and why it broke, while its state stays the profile's", () => {
    const { store, reg } = withStore();
    store.setEngineHealth({
      engine: "ia_scholar",
      checked_at: "2026-10-03T02:03:10.337Z",
      ok: false,
      detail: "ia_scholar: the results container was not where it should be",
      broken_since: "2026-09-19T02:02:12.407Z",
      links: null,
    });
    const listed = engines(reg) as Listed;
    // The state word is the profile's, and the same as a healthy engine's on that profile.
    expect(listed["ia_scholar"]!.state).toBe(listed["google"]!.state);
    expect(listed["ia_scholar"]).toMatchObject({
      last_probe: { at: "2026-10-03T02:03:10.337Z", result: "broken", detail: "ia_scholar: the results container was not where it should be" },
      broken_since: { at: "2026-09-19T02:02:12.407Z", reason: "ia_scholar: the results container was not where it should be" },
    });
    store.close();
  });

  /** Card EH1: a minimal `Holds` for the two questions health asks. */
  const holdsOf = (governed: string[], held: string[]) => ({ governs: (id: string) => governed.includes(id), held: (id: string) => held.includes(id) }) as never;

  it("says broken_since null for an engine on an identity this node governs and does not hold, and the store's own for one it holds or does not govern (card EH1)", () => {
    const { store, reg } = withStore();
    const broken = (engine: string) =>
      store.setEngineHealth({ engine, checked_at: "2026-10-03T02:03:10.337Z", ok: false, detail: `${engine}: broken`, broken_since: "2026-09-19T02:02:12.407Z", links: null });
    broken("ia_scholar");
    broken("tapesearch");
    const profileOf = (engine: string) => engineFor(engine)!.profile;
    expect(profileOf("ia_scholar")).not.toBe(profileOf("tapesearch"));
    // Governed, and held elsewhere: null, though the store has it; the probe row stays.
    reg.setHolds(holdsOf([profileOf("ia_scholar")], []));
    let listed = engines(reg) as Listed;
    expect(listed["ia_scholar"]).toMatchObject({ broken_since: null, last_probe: { result: "broken" } });
    // Another profile, not governed here: this node's own store answers.
    expect(listed["tapesearch"]).toMatchObject({ broken_since: { reason: "tapesearch: broken" } });
    // Governed and held here: its own.
    reg.setHolds(holdsOf([profileOf("ia_scholar")], [profileOf("ia_scholar")]));
    listed = engines(reg) as Listed;
    expect(listed["ia_scholar"]).toMatchObject({ broken_since: { reason: "ia_scholar: broken" } });
    // No holds at all: as before.
    reg.setHolds(null);
    expect((engines(reg) as Listed)["ia_scholar"]).toMatchObject({ broken_since: { reason: "ia_scholar: broken" } });
    store.close();
  });

  it("names a passed probe, with what it saw, and nothing broken", () => {
    const { store, reg } = withStore();
    store.setEngineHealth({
      engine: "google",
      checked_at: "2026-10-04T02:35:17.367Z",
      ok: true,
      detail: "reads its results page; the site is publishing no links",
      broken_since: null,
      links: "none",
    });
    expect((engines(reg) as Listed)["google"]).toMatchObject({
      last_probe: { at: "2026-10-04T02:35:17.367Z", result: "ok", detail: "reads its results page; the site is publishing no links" },
      broken_since: null,
    });
    store.close();
  });

  it("says null for an engine never probed, whether it has no row or only its first sighting", () => {
    const { store, reg } = withStore();
    expect((engines(reg) as Listed)["people_familytreenow"]).toMatchObject({ last_probe: null, broken_since: null });
    scheduleUnseen(reg, Date.parse("2026-09-29T14:44:04.773Z"));
    expect(store.engineHealth("people_familytreenow")!.detail).toBe(SEEN_NOT_CHECKED);
    expect((engines(reg) as Listed)["people_familytreenow"]).toMatchObject({ probe: "weekly", last_probe: null, broken_since: null });
    store.close();
  });

  it("says a probe-less engine is not probed, from its first sighting, and never reports a probe for it", () => {
    const { store, reg } = withStore();
    scheduleUnseen(reg, Date.parse("2026-09-29T19:23:01.206Z"));
    for (const id of ["court_search_md", "assessor_lookup_md", "license_search_md_physicians", "obituary_tributearchive"]) {
      expect(store.engineHealth(id)!.detail, id).toBe(NOT_PROBED);
      expect((engines(reg) as Listed)[id], id).toMatchObject({ probe: "none", last_probe: null, broken_since: null });
    }
    store.close();
  });

  it("corrects a probe-less engine seeded with the old promise, keeping its time", () => {
    const { store, reg } = withStore();
    store.setEngineHealth({
      engine: "court_search_md",
      checked_at: "2026-09-29T19:23:01.206Z",
      ok: true,
      detail: SEEN_NOT_CHECKED,
      broken_since: null,
      links: null,
    });
    scheduleUnseen(reg, Date.parse("2026-10-04T03:00:00.000Z"));
    expect(store.engineHealth("court_search_md")).toMatchObject({ checked_at: "2026-09-29T19:23:01.206Z", detail: NOT_PROBED });
    store.close();
  });
});
