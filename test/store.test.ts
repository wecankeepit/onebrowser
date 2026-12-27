import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { dayKey, Store, type BmoretgifRepeat, type Challenge } from "../src/store/index.ts";
import { MIGRATIONS } from "../src/store/schema.ts";

let dir: string;
let store: Store;

function challenge(over: Partial<Challenge> = {}): Challenge {
  return {
    id: "ch_1",
    profile: "nytimes",
    kind: "login",
    url: "https://myaccount.nytimes.com/auth/login",
    title: "Log in",
    detected_at: new Date().toISOString(),
    detected_during: "keepalive",
    session_id: null,
    handler: "notify",
    resolved_at: null,
    resolution: null,
    resolve_seconds: null,
    acknowledged_at: null,
    ...over,
  };
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "onebrowser-store-"));
  store = new Store(join(dir, "onebrowser.sqlite"));
});

afterEach(async () => {
  store.close();
  await rm(dir, { recursive: true, force: true });
});

describe("migrations", () => {
  it("applies every migration on a fresh database", () => {
    expect(store.version).toBe(MIGRATIONS.length);
  });

  it("is idempotent, so reopening an existing database changes nothing", () => {
    const file = join(dir, "onebrowser.sqlite");
    store.appendEvent({ level: "info", type: "test", msg: "before" });
    store.close();

    const reopened = new Store(file);
    expect(reopened.version).toBe(MIGRATIONS.length);
    expect(reopened.recentEvents().map((e) => e.msg)).toEqual(["before"]);
    reopened.close();
    store = new Store(file);
  });

  it("creates the database directory when it does not exist", () => {
    const nested = new Store(join(dir, "a", "b", "onebrowser.sqlite"));
    expect(nested.version).toBe(MIGRATIONS.length);
    nested.close();
  });
});

describe("events", () => {
  it("returns the tail newest first", () => {
    for (let i = 0; i < 60; i++) {
      store.appendEvent({ level: "info", type: "test", msg: `event ${i}`, profile: "anon" });
    }
    const tail = store.recentEvents(50);
    expect(tail).toHaveLength(50);
    expect(tail[0]!.msg).toBe("event 59");
    expect(tail[49]!.msg).toBe("event 10");
  });

  it("keeps rows beyond the tail for GET /api/events to page back to", () => {
    for (let i = 0; i < 60; i++) {
      store.appendEvent({ level: "info", type: "test", msg: `event ${i}` });
    }
    expect(store.queryEvents({ limit: 500 })).toHaveLength(60);
  });

  it("filters by profile and by type", () => {
    store.appendEvent({ level: "info", type: "search.completed", msg: "a", profile: "anon" });
    store.appendEvent({ level: "warn", type: "challenge.detected", msg: "b", profile: "nytimes" });
    store.appendEvent({ level: "info", type: "search.completed", msg: "c", profile: "anon" });

    expect(store.queryEvents({ profile: "anon" }).map((e) => e.msg)).toEqual(["c", "a"]);
    expect(store.queryEvents({ type: "challenge.detected" }).map((e) => e.msg)).toEqual(["b"]);
    expect(store.queryEvents({ profile: "anon", type: "challenge.detected" })).toEqual([]);
  });

  it("records a daemon-level event with no profile", () => {
    store.appendEvent({ level: "info", type: "config.reloaded", msg: "reloaded" });
    expect(store.recentEvents()[0]!.profile).toBeNull();
  });
});

describe("daily counters", () => {
  it("starts at zero for a profile that has done nothing", () => {
    expect(store.counters("anon")).toEqual({
      sessions_today: 0,
      navigations_today: 0,
      denials_today: 0,
      interstitials_today: 0,
      sso_roundtrips_today: 0,
      // M21: what sleeping cost and saved today.
      sleeps_today: 0,
      wakes_today: 0,
      wake_failures_today: 0,
    });
  });

  it("accumulates per profile", () => {
    store.increment("anon", "navigations_today");
    store.increment("anon", "navigations_today", 2);
    store.increment("nytimes", "denials_today");

    expect(store.counters("anon").navigations_today).toBe(3);
    expect(store.counters("anon").denials_today).toBe(0);
    expect(store.counters("nytimes").denials_today).toBe(1);
  });

  it("keeps each calendar day separate, so _today rolls over on its own", () => {
    const yesterday = dayKey(Date.now() - 86_400_000);
    store.increment("anon", "navigations_today", 5, yesterday);
    store.increment("anon", "navigations_today", 1);

    expect(store.counters("anon", yesterday).navigations_today).toBe(5);
    expect(store.counters("anon").navigations_today).toBe(1);
  });

  it("survives a reopen, which is the whole reason the store exists", () => {
    const file = join(dir, "onebrowser.sqlite");
    store.increment("anon", "navigations_today", 7);
    store.close();

    const reopened = new Store(file);
    expect(reopened.counters("anon").navigations_today).toBe(7);
    reopened.close();
    store = new Store(file);
  });
});

describe("challenges", () => {
  it("stores and reads back the section 9 shape", () => {
    const inserted = store.insertChallenge(challenge());
    // Card L1: the wall ladder's three columns, at rest; card AW1: and the node it was copied from.
    expect(store.challenge("ch_1")).toEqual({ ...inserted, probes: 0, probed_at: null, looked_at: null, copied_from: null });
  });

  it("lists only unresolved challenges, oldest first", () => {
    store.insertChallenge(challenge({ id: "ch_1", detected_at: "2026-09-05T10:00:00.000Z" }));
    store.insertChallenge(challenge({ id: "ch_2", detected_at: "2026-09-05T09:00:00.000Z" }));
    expect(store.openChallenges().map((c) => c.id)).toEqual(["ch_2", "ch_1"]);

    store.resolveChallenge("ch_2", "human");
    expect(store.openChallenges().map((c) => c.id)).toEqual(["ch_1"]);
  });

  it("records the resolution and how long it took", () => {
    const detected = new Date("2026-09-05T10:00:00.000Z");
    store.insertChallenge(challenge({ detected_at: detected.toISOString() }));

    const resolved = store.resolveChallenge("ch_1", "human", new Date(detected.getTime() + 95_000));
    expect(resolved).toMatchObject({
      resolution: "human",
      resolve_seconds: 95,
      resolved_at: "2026-09-05T10:01:35.000Z",
    });
  });

  it("does not re-resolve a challenge that is already closed", () => {
    store.insertChallenge(challenge());
    store.resolveChallenge("ch_1", "auto");
    store.resolveChallenge("ch_1", "abandoned");
    expect(store.challenge("ch_1")!.resolution).toBe("auto");
  });

  it("reports the profile's pending challenge, if any", () => {
    expect(store.pendingChallenge("nytimes")).toBeNull();
    store.insertChallenge(challenge());
    expect(store.pendingChallenge("nytimes")!.id).toBe("ch_1");
    expect(store.pendingChallenge("anon")).toBeNull();
  });
});

describe("renaming a profile", () => {
  it("moves every row that referred to it", () => {
    store.appendEvent({ level: "info", type: "profile.started", msg: "up", profile: "nytimes" });
    store.appendEvent({ level: "info", type: "profile.started", msg: "up", profile: "ft" });
    store.insertChallenge(challenge({ id: "ch_a", profile: "nytimes" }));
    store.increment("nytimes", "navigations_today", 3);
    store.setKeepalive({
      profile: "nytimes",
      mode: "interval",
      last_at: "2026-09-05T10:00:00.000Z",
      last_result: "ok",
      next_at: "2026-09-08T10:00:00.000Z",
      expires_at: null,
    });
    store.setResetState({
      profile: "nytimes",
      last_at: null,
      last_trigger: null,
      next_at: "2026-09-12T00:00:00.000Z",
    });

    expect(store.renameProfile("nytimes", "pgcmls")).toBe(5);

    expect(store.queryEvents({ profile: "pgcmls" })).toHaveLength(1);
    expect(store.queryEvents({ profile: "nytimes" })).toEqual([]);
    expect(store.challenge("ch_a")!.profile).toBe("pgcmls");
    expect(store.counters("pgcmls").navigations_today).toBe(3);
    expect(store.counters("nytimes").navigations_today).toBe(0);
    expect(store.keepalive("pgcmls").last_result).toBe("ok");
    expect(store.resetState("pgcmls").next_at).toBe("2026-09-12T00:00:00.000Z");
    // Another profile's rows are untouched.
    expect(store.queryEvents({ profile: "ft" })).toHaveLength(1);
  });

  it("does nothing when the name is unchanged", () => {
    expect(store.renameProfile("anon", "anon")).toBe(0);
  });

  it("refuses to merge two profiles that both have state", () => {
    store.setKeepalive({
      profile: "nytimes",
      mode: "interval",
      last_at: null,
      last_result: null,
      next_at: null,
      expires_at: null,
    });
    store.setKeepalive({
      profile: "pgcmls",
      mode: "interval",
      last_at: null,
      last_result: null,
      next_at: null,
      expires_at: null,
    });
    expect(() => store.renameProfile("nytimes", "pgcmls")).toThrow(/refusing to merge/);
    // And it left the first one alone.
    expect(store.keepalive("nytimes").profile).toBe("nytimes");
  });

  it("is a no-op for a profile the store has never seen", () => {
    expect(store.renameProfile("ghost", "spirit")).toBe(0);
  });
});

describe("reset state", () => {
  it("is empty for a profile that has never been reset", () => {
    expect(store.resetState("anon")).toEqual({
      profile: "anon",
      last_at: null,
      last_trigger: null,
      next_at: null,
    });
  });

  it("records the trigger alongside the schedule", () => {
    store.setResetState({
      profile: "anon",
      last_at: "2026-09-05T10:00:00.000Z",
      last_trigger: "breaker",
      next_at: "2026-09-12T10:00:00.000Z",
    });
    expect(store.resetState("anon")).toMatchObject({
      last_trigger: "breaker",
      next_at: "2026-09-12T10:00:00.000Z",
    });
  });
});

describe("keep-alive state", () => {
  it("is empty for a profile that has never been visited", () => {
    expect(store.keepalive("ft")).toEqual({
      profile: "ft",
      mode: "interval",
      expires_at: null,
      last_at: null,
      last_result: null,
      next_at: null,
    });
  });

  it("overwrites in place rather than accumulating rows", () => {
    store.setKeepalive({
      profile: "ft",
      mode: "interval",
      expires_at: null,
      last_at: "2026-09-05T10:00:00.000Z",
      last_result: "ok",
      next_at: "2026-09-09T10:00:00.000Z",
    });
    store.setKeepalive({
      profile: "ft",
      mode: "interval",
      expires_at: null,
      last_at: "2026-09-09T10:00:00.000Z",
      last_result: "login_required",
      next_at: "2026-09-13T10:00:00.000Z",
    });

    expect(store.keepalive("ft")).toEqual({
      profile: "ft",
      mode: "interval",
      expires_at: null,
      last_at: "2026-09-09T10:00:00.000Z",
      last_result: "login_required",
      next_at: "2026-09-13T10:00:00.000Z",
    });
  });
});

describe("the consumer cache, asked how old an answer may be", () => {
  const stored = new Date("2026-10-03T12:00:00.000Z");
  const later = (seconds: number) => new Date(stored.getTime() + seconds * 1000);
  beforeEach(() => store.cacheResponse("k", "search", { ok: true }, 24 * 3600 * 1000, stored));

  it("serves an entry younger than maxAge, and the same entry with no maxAge at all", () => {
    expect(store.cachedResponse("k", later(30), 60_000)).toEqual({ ok: true });
    expect(store.cachedResponse("k", later(3600))).toEqual({ ok: true });
  });

  it("does not serve one as old as maxAge or older, and 0 never serves one", () => {
    expect(store.cachedResponse("k", later(60), 60_000)).toBeNull();
    expect(store.cachedResponse("k", later(3600), 60_000)).toBeNull();
    expect(store.cachedResponse("k", stored, 0)).toBeNull();
  });

  it("leaves the entry in place for the next ask that allows its age", () => {
    expect(store.cachedResponse("k", later(3600), 0)).toBeNull();
    expect(store.cachedResponse("k", later(3600), 7200_000)).toEqual({ ok: true });
  });

  it("still lets the TTL expire an entry a maxAge would allow", () => {
    expect(store.cachedResponse("k", later(25 * 3600), 48 * 3600 * 1000)).toBeNull();
  });
});

describe("a bmoreTGIF run's counts, merged into after the run (the manager's card on run 46)", () => {
  it("adds and replaces the keys given and keeps every other", () => {
    const id = store.startBmoretgifRun("2026-10-30", "assemble");
    store.finishBmoretgifRun(id, { state: "draft", counts: { read: 17, registryHappenings: 118, full: true, flagsRaised: "no-own-page 40" } });
    store.mergeBmoretgifRunCounts(id, { registryListings: 270, registryDeleted: 3, registryOrphans: 0, read: 18 });
    expect(store.bmoretgifRunsOn("2026-10-30").find((run) => run.id === id)!.counts).toEqual({
      read: 18,
      registryHappenings: 118,
      full: true,
      flagsRaised: "no-own-page 40",
      registryListings: 270,
      registryDeleted: 3,
      registryOrphans: 0,
    });
  });

  it("starts from nothing on a run that kept no counts, and touches no other run", () => {
    const bare = store.startBmoretgifRun("2026-10-30", "assemble");
    const other = store.startBmoretgifRun("2026-10-30", "assemble");
    store.finishBmoretgifRun(other, { state: "ok", counts: { read: 1 } });
    store.mergeBmoretgifRunCounts(bare, { registryDeleted: 2 });
    const runs = store.bmoretgifRunsOn("2026-10-30");
    expect(runs.find((run) => run.id === bare)!.counts).toEqual({ registryDeleted: 2 });
    expect(runs.find((run) => run.id === other)!.counts).toEqual({ read: 1 });
  });
});

describe("a standing happening's repeat rule (migration 044, plans 3eaf3eb and 7c9cfcc)", () => {
  const happening = (title: string, decided_by = "record") =>
    store.addBmoretgifHappening({ sponsor_host: "venue.example", title, first_seen: "2026-03-27", last_seen: "2026-03-27", kind: "standing", primary_url: `https://venue.example/${title}`, ticket_url: null, youtube_url: null, place_id: null, decided_by, notes: null });
  const rule = (patch: Partial<Omit<BmoretgifRepeat, "happening_id" | "updated_at">> = {}): Omit<BmoretgifRepeat, "happening_id" | "updated_at"> => ({
    recurs: "weekly", weekdays: ["Mon"], ordinal: null, time: "16:00", since: null, through: null, except: null, words: "weekly Mon 4p",
    link: "https://venue.example/", link_checked_at: null, link_alive: null, decided_by: "record", ...patch,
  });

  it("is kept per happening, read back as saved, and replaced by a later save", () => {
    const swing = happening("swing");
    expect(store.bmoretgifRepeat(swing)).toBeNull();
    // "weekly Mon and Fri 7p", the days given out of order and twice.
    store.saveBmoretgifRepeat(swing, rule({ weekdays: ["Fri", "Mon", "Fri"], time: "19:00", words: "weekly Mon and Fri 7p" }), new Date("2026-11-03T23:00:00Z"));
    expect(store.bmoretgifRepeat(swing)).toEqual({
      happening_id: swing, recurs: "weekly", weekdays: ["Mon", "Fri"], ordinal: null, time: "19:00", since: null, through: null, except: null, words: "weekly Mon and Fri 7p",
      link: "https://venue.example/", link_checked_at: null, link_alive: null, decided_by: "record", updated_at: "2026-11-03T23:00:00.000Z",
    });
    // "monthly first Fri 9p", its link checked and dead.
    store.saveBmoretgifRepeat(swing, rule({ recurs: "monthly", weekdays: ["Fri"], ordinal: "first", time: "21:00", link_checked_at: "2026-11-03T23:05:00.000Z", link_alive: false }));
    expect(store.bmoretgifRepeat(swing)).toMatchObject({ recurs: "monthly", weekdays: ["Fri"], ordinal: "first", time: "21:00", link_alive: false });
    // "weekly Tue 3p through Oct 28", alive.
    store.saveBmoretgifRepeat(swing, rule({ weekdays: ["Tue"], time: "15:00", through: "2026-10-28", link_alive: true }));
    expect(store.bmoretgifRepeat(swing)).toMatchObject({ weekdays: ["Tue"], through: "2026-10-28", link_alive: true });
    // The record's page 103, 126, 138 and a season's span (plan 7c9cfcc).
    store.saveBmoretgifRepeat(swing, rule({ weekdays: ["Sun"], time: "07:00", except: "Jan-Mar", words: "weekly Sun 7a (except Jan-Mar)" }));
    expect(store.bmoretgifRepeat(swing)).toMatchObject({ except: "Jan-Mar", words: "weekly Sun 7a (except Jan-Mar)" });
    store.saveBmoretgifRepeat(swing, rule({ recurs: "monthly", weekdays: ["Sun"], ordinal: "second", time: null, except: "Jan,Feb", words: "monthly second Sun (except Jan & Feb)" }));
    expect(store.bmoretgifRepeat(swing)).toMatchObject({ ordinal: "second", time: null, except: "Jan,Feb" });
    store.saveBmoretgifRepeat(swing, rule({ recurs: "every-other-month", weekdays: ["Sun"], ordinal: "last", time: "12:00", words: "every other month last Sun noon" }));
    expect(store.bmoretgifRepeat(swing)).toMatchObject({ recurs: "every-other-month", ordinal: "last", time: "12:00", except: null });
    store.saveBmoretgifRepeat(swing, rule({ weekdays: ["Thu"], since: "2025-09-01", through: "2026-04-30", words: "weekly Thu 4p Sep through Apr" }));
    expect(store.bmoretgifRepeat(swing)).toMatchObject({ since: "2025-09-01", through: "2026-04-30" });
  });

  it("refuses a day, a time or a date it does not know, and a recurs or ordinal outside the rule's words", () => {
    const swing = happening("swing");
    expect(() => store.saveBmoretgifRepeat(swing, rule({ weekdays: ["Monday" as never] }))).toThrow(/Mon\.\.Sun, not Monday/);
    expect(() => store.saveBmoretgifRepeat(swing, rule({ time: "7p" }))).toThrow(/HH:MM, not 7p/);
    expect(() => store.saveBmoretgifRepeat(swing, rule({ through: "Oct 28" }))).toThrow(/through is YYYY-MM-DD, not Oct 28/);
    expect(() => store.saveBmoretgifRepeat(swing, rule({ since: "Sep" }))).toThrow(/since is YYYY-MM-DD, not Sep/);
    expect(() => store.saveBmoretgifRepeat(swing, rule({ except: "Jan & Feb" }))).toThrow(/except is months/);
    expect(() => store.saveBmoretgifRepeat(swing, rule({ except: "January" }))).toThrow(/except is months/);
    expect(() => store.saveBmoretgifRepeat(swing, rule({ words: null as never }))).toThrow(/NOT NULL/);
    expect(() => store.saveBmoretgifRepeat(swing, rule({ recurs: "daily" as never }))).toThrow(/CHECK/);
    expect(() => store.saveBmoretgifRepeat(swing, rule({ recurs: "monthly", ordinal: "fifth" as never }))).toThrow(/CHECK/);
    expect(() => store.saveBmoretgifRepeat(999_999, rule())).toThrow(/FOREIGN KEY/);
    expect(store.bmoretgifRepeat(swing)).toBeNull();
  });

  it("lists every rule with its happening, or those on any of the weekdays asked, by happening id", () => {
    const mon = happening("mon");
    const friSat = happening("fri-sat");
    const fri = happening("first-fri");
    happening("no-rule");
    store.saveBmoretgifRepeat(mon, rule());
    store.saveBmoretgifRepeat(friSat, rule({ weekdays: ["Sat", "Fri"], time: "20:00" }));
    store.saveBmoretgifRepeat(fri, rule({ recurs: "monthly", weekdays: ["Fri"], ordinal: "first", time: null }));

    const all = store.bmoretgifRepeatsOn();
    expect(all.map((r) => r.happening_id)).toEqual([mon, friSat, fri]);
    expect(all[1]).toMatchObject({ weekdays: ["Fri", "Sat"], time: "20:00", happening: { id: friSat, title: "fri-sat", kind: "standing", decided_by: "record" } });
    expect(all[1]!.happening).toEqual(store.bmoretgifHappening(friSat));
    // A weekend: Fri, Sat, Sun.
    expect(store.bmoretgifRepeatsOn(["Fri", "Sat", "Sun"]).map((r) => r.happening.title)).toEqual(["fri-sat", "first-fri"]);
    expect(store.bmoretgifRepeatsOn(["Sun"])).toEqual([]);
    expect(store.bmoretgifRepeatsOn([])).toEqual([]);
  });

  it("goes with its happening", () => {
    // A happening collation keeps, whose listings a later read of its source drops, is deleted as an orphan.
    const listing = (title: string) => ({ friday: "2026-10-30", source: "src", url: `https://x.example/${title}`, excerpt: null, start: "2026-10-30T20:00", end: null, evidence: "x" });
    const row = { sponsor_host: "x.example", title: "orphan", first_seen: "2026-10-30", last_seen: "2026-10-30", kind: "standing" as const, primary_url: null, ticket_url: null, youtube_url: null, place_id: null, decided_by: "model", notes: null };
    const id = store.replaceBmoretgifListingsOn("2026-10-30", [{ row, listings: [listing("orphan")] }], { reread: ["src"] }).ids[0]!;
    const kept = happening("kept");
    store.saveBmoretgifRepeat(id, rule({ decided_by: "model" }));
    store.saveBmoretgifRepeat(kept, rule());
    expect(store.replaceBmoretgifListingsOn("2026-10-30", [], { reread: ["src"] }).orphans).toBe(1);
    expect(store.bmoretgifHappening(id)).toBeNull();
    expect(store.bmoretgifRepeat(id)).toBeNull();
    expect(store.bmoretgifRepeatsOn().map((r) => r.happening_id)).toEqual([kept]);
  });

  it("stays, with its rule, when a record row's sighting is dropped by a later read (plan e4b7965)", () => {
    const listing = { friday: "2026-10-30", source: "src", url: "https://venue.example/chess", excerpt: null, start: "2026-10-30T20:00", end: null, evidence: "x" };
    const seeded = happening("chess");
    store.saveBmoretgifRepeat(seeded, rule());
    // A curator's sighting of the seeded row adds a listing; the source's next read no longer has it.
    store.replaceBmoretgifListingsOn("2026-10-30", [{ id: seeded, row: store.bmoretgifHappening(seeded)!, listings: [listing] }], { reread: ["src"] });
    expect(store.replaceBmoretgifListingsOn("2026-10-30", [], { reread: ["src"] }).orphans).toBe(0);
    expect(store.bmoretgifHappening(seeded)).toMatchObject({ title: "chess", decided_by: "record" });
    expect(store.bmoretgifRepeat(seeded)).toMatchObject({ words: "weekly Mon 4p" });
  });

  it("stays, with its rule, when collation decided it and the record's rule was saved on it (plan 1858926)", () => {
    const listing = { friday: "2026-10-30", source: "src", url: "https://venue.example/trivia", excerpt: null, start: "2026-10-30T20:00", end: null, evidence: "x" };
    const row = { sponsor_host: "venue.example", title: "trivia", first_seen: "2026-10-30", last_seen: "2026-10-30", kind: "one-weekend" as const, primary_url: null, ticket_url: null, youtube_url: null, place_id: null, decided_by: "collation", notes: null };
    const adopted = store.replaceBmoretgifListingsOn("2026-10-30", [{ row, listings: [listing] }], { reread: ["src"] }).ids[0]!;
    store.saveBmoretgifRepeat(adopted, rule());
    expect(store.replaceBmoretgifListingsOn("2026-10-30", [], { reread: ["src"] }).orphans).toBe(0);
    expect(store.bmoretgifHappening(adopted)).toMatchObject({ title: "trivia", decided_by: "collation" });
    expect(store.bmoretgifRepeat(adopted)).toMatchObject({ decided_by: "record" });
  });
});

describe("a place's website and its one-time backfill (migration 043, plan 5536755)", () => {
  const placed = (address: string, google: string | null, website?: string | null) =>
    store.saveBmoretgifPlace({ address, state: "placed", matched_address: null, lat: 39.3, lon: -76.6, geoid: "24510", source: "places", name: address, formatted_address: null, google_place_id: google, maps_url: null, website });

  it("is kept with the row, read back by both reads, and replaced with what a later save says", () => {
    const id = placed("places:hall", "g-hall", "https://hall.test/");
    expect(store.bmoretgifPlace("places:hall")!.website).toBe("https://hall.test/");
    expect(store.bmoretgifPlaceById(id)!.website).toBe("https://hall.test/");
    placed("places:bare", "g-bare");
    expect(store.bmoretgifPlace("places:bare")!.website).toBeNull();
    store.saveBmoretgifPlace({ address: "1 main st", state: "placed", matched_address: "1 MAIN ST", lat: 1, lon: 2, geoid: "24510" });
    expect(store.bmoretgifPlace("1 main st")!.website).toBeNull();
  });

  it("asks once per Google place without one, sets every row of it, writes only with write, and leaves a kept website alone", () => {
    const zoo = [placed("places:zoo", "g-zoo"), placed("places:maryland zoo", "g-zoo")];
    const hall = placed("places:hall", "g-hall", "https://hall.test/");
    const none = placed("places:none", "g-none");
    placed("places:census", null);
    store.saveBmoretgifPlace({ address: "places:missed", state: "unplaced", matched_address: null, lat: null, lon: null, geoid: null, source: "places", google_place_id: "g-missed" });
    expect(store.bmoretgifGooglePlacesWithoutWebsite()).toEqual(["g-none", "g-zoo"]);

    // Places gave g-zoo a site, g-none nothing; g-hall's kept site is not asked about or replaced.
    const websites = { "g-zoo": "https://zoo.test/", "g-hall": "https://elsewhere.test/" };
    const dry = store.backfillBmoretgifPlaceWebsites(websites);
    expect(dry).toEqual(zoo.map((id) => ({ id, google_place_id: "g-zoo", website: "https://zoo.test/" })));
    expect(store.bmoretgifPlaceById(zoo[0]!)!.website).toBeNull();

    expect(store.backfillBmoretgifPlaceWebsites(websites, { write: true })).toHaveLength(2);
    expect(zoo.map((id) => store.bmoretgifPlaceById(id)!.website)).toEqual(["https://zoo.test/", "https://zoo.test/"]);
    expect(store.bmoretgifPlaceById(hall)!.website).toBe("https://hall.test/");
    expect(store.bmoretgifPlaceById(none)!.website).toBeNull();
    // Once is enough: a second pass finds nothing.
    expect(store.backfillBmoretgifPlaceWebsites(websites)).toEqual([]);
    expect(store.bmoretgifGooglePlacesWithoutWebsite()).toEqual(["g-none"]);
  });
});

describe("the registry's addresses without their tracking parameters (the manager's ruling on run 49)", () => {
  it("lists what it would change, writes only with write, and leaves clean addresses and other fields alone", async () => {
    const { withoutTracking } = await import("../src/bmoretgif/collate.ts");
    const row = (title: string, primary: string | null, ticket: string | null) =>
      store.replaceBmoretgifListingsOn("2026-10-30", [
        { row: { sponsor_host: "x.example", title, first_seen: "2026-10-30", last_seen: "2026-10-30", kind: "one-weekend", primary_url: primary, ticket_url: ticket, youtube_url: null, place_id: null, decided_by: "model", notes: null }, listings: [{ friday: "2026-10-30", source: title, url: `https://x.example/${title}`, excerpt: null, start: "2026-10-30T20:00", end: null, evidence: "x" }] },
      ], { reread: [title] }).ids[0]!;
    const t4t = row("t4t", "https://www.eventbrite.com/e/t4tfest-1234?aff=ebdssbdestsearch", null);
    const both = row("both", "https://a.example/e?utm_source=x&id=7", "https://tix.example/t?fbclid=abc");
    const clean = row("clean", "https://a.example/e?id=8", null);

    const dry = store.stripBmoretgifTrackingUrls(withoutTracking);
    expect(dry).toEqual([
      { id: t4t, field: "primary_url", before: "https://www.eventbrite.com/e/t4tfest-1234?aff=ebdssbdestsearch", after: "https://www.eventbrite.com/e/t4tfest-1234" },
      { id: both, field: "primary_url", before: "https://a.example/e?utm_source=x&id=7", after: "https://a.example/e?id=7" },
      { id: both, field: "ticket_url", before: "https://tix.example/t?fbclid=abc", after: "https://tix.example/t" },
    ]);
    expect(store.bmoretgifHappening(t4t)!.primary_url).toContain("aff=");

    expect(store.stripBmoretgifTrackingUrls(withoutTracking, { write: true })).toHaveLength(3);
    expect(store.bmoretgifHappening(t4t)!.primary_url).toBe("https://www.eventbrite.com/e/t4tfest-1234");
    expect(store.bmoretgifHappening(both)).toMatchObject({ primary_url: "https://a.example/e?id=7", ticket_url: "https://tix.example/t", title: "both" });
    expect(store.bmoretgifHappening(clean)!.primary_url).toBe("https://a.example/e?id=8");
    // Once is enough: a second pass finds nothing.
    expect(store.stripBmoretgifTrackingUrls(withoutTracking)).toEqual([]);
  });
});
