/**
 * Card TH1b (24 December 2026): the eight remarks the Linux worker's and the manager's second look at TH1 made. In memory: a made-up Registry and store, example names, no site, no peer.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { EMPTY_STATE } from "../src/holds/document.ts";
import { RegistryHoldState } from "../src/holds/state.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { allRows, lookAtMachine, privacyLeaks, type Facts, type Row } from "../src/this-machine/look.ts";
import { loadEngines } from "../src/engines/index.ts";
import { ownRefreshLook, profileFacts, programProofAt, routeProfiles } from "../src/this-machine/own.ts";
import { baseConfig, TEST_QUIET_FILE, yaml } from "./helpers.ts";

const NOW = Date.parse("2026-12-24T18:00:00.000Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const iso = (ms: number): string => new Date(ms).toISOString();
const ago = (ms: number): string => iso(NOW - ms);
const ahead = (ms: number): string => iso(NOW + ms);

const secrets = { username: "env:TH1B_USER", password: "env:TH1B_PASSWORD" };
const PASS = { id: "pgcmls", class: "subs", cdp_port: 7711, domains: ["pgcmls.info", "nytimes.com"], refresh: { recipe: "pgcmls-nytimes", margin: "2h", renews_here: true }, secrets };
const WIRED = { id: "wired", class: "subs", cdp_port: 7715, domains: ["wired.com"], keepalive: { signed_in_when: "#account", every: "5d", url: "https://www.wired.com/" } };

function docFor(node: string, profiles: object[], mutate: (doc: any) => void = () => {}) {
  const doc = baseConfig() as any;
  doc.node = node;
  doc.profiles = [doc.profiles[0], ...profiles];
  mutate(doc);
  return doc;
}
const config = (profiles: object[], node = "linuxbox", mutate?: (doc: any) => void) => parseConfig(yaml(docFor(node, profiles, mutate)));

function facts(cfg: ReturnType<typeof config>, more: Partial<Facts> = {}): Facts {
  return {
    now: NOW,
    config: cfg,
    keys: { here: {}, at: NOW - 60_000, store: null },
    gogClient: null,
    profiles: [],
    programs: [],
    webSeats: false,
    seats: [],
    pages: [],
    accounts: [],
    paired: null,
    chromeFound: true,
    windows: { headless: false, configured: false, desktop: true, since: null },
    extension: { reachedAt: null, lostAt: null, lostSince: null },
    heldBy: {},
    heldBasis: "holds",
    attention: [],
    failing: [],
    ...more,
  };
}
const row = (f: Facts, id: string): Row => allRows(f).find((r) => r.id === id) ?? (() => { throw new Error(`no row ${id}`); })();

/** A made-up node: a Registry over an in-memory store, and the state the hold document is adopted into. */
function node(profiles: object[], name = "linuxbox") {
  const cfg = config(profiles, name);
  const registry = new Registry({ config: cfg, store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE, signInValues: { resolve: async () => "made-up" } });
  return { cfg, registry, store: registry.store, state: new RegistryHoldState({ registry }) };
}
/** What the daemon's own run leaves: the keep-alive row and, right after, its `refresh.completed` event. */
function ownRun(store: Store, at: number, ok: boolean, expires: number | null = null, reason: "error" | "login_required" = "error") {
  store.setKeepalive({ profile: "pgcmls", mode: "recipe", last_at: iso(at), last_result: ok ? "ok" : reason, next_at: iso(at + 6 * HOUR), expires_at: ok ? (expires === null ? null : iso(expires)) : null });
  store.appendEvent({ level: ok ? "info" : "warn", profile: "pgcmls", type: "refresh.completed", msg: ok ? `pgcmls-nytimes: renewed${expires === null ? "" : `, expires ${iso(expires)}`} (812ms)` : "pgcmls-nytimes stopped at entitlement: the pass is not carried (9ms)", at: iso(at + 2000) });
}
const look = (n: ReturnType<typeof node>, more: Partial<Facts> = {}) => facts(n.cfg, { profiles: profileFacts(n.cfg, n.registry.status().profiles, n.store), ...more });

describe("1, 2 and 8: a pass says ok from this machine's own visit, and never past its end", () => {
  it("B1: the other node's good renewal, told through the hold document, makes the keep-alive row say signed_in with its time, and the row is NOT this machine's: no ok, no looked_at", () => {
    const n = node([PASS]);
    n.state.seed("pgcmls", { ...EMPTY_STATE(), refresh: { ranAt: NOW - 3 * HOUR, nextDue: NOW + 3 * HOUR, expiresAt: NOW + 4 * DAY } });
    // The status itself says what the bug was: signed in, checked then, from a run this machine never made.
    expect(n.registry.status().profiles.find((p) => p.id === "pgcmls")).toMatchObject({ auth: "signed_in", auth_checked_at: ago(3 * HOUR) });
    const f = look(n);
    expect(row(f, "sign-in:pgcmls")).toMatchObject({ state: "unknown", looked_at: null });
    expect(f.profiles.find((p) => p.id === "pgcmls")).toMatchObject({ auth: "unknown", checkedAt: null, own: null });
  });

  it("B2: this machine's own good run (its event follows the row) is ok, until the end that run reported; its looked_at is its own", () => {
    const n = node([PASS]);
    ownRun(n.store, NOW - 3 * DAY, true, NOW + 2 * DAY);
    // Three days old, and a rhythm of two days would call it old; the pass runs two days more, and the machine's own word stands until then.
    const f = look(n);
    expect(row(f, "sign-in:pgcmls")).toMatchObject({ state: "ok", looked_at: ago(3 * DAY - 2000) });
    expect(f.profiles.find((p) => p.id === "pgcmls")).toMatchObject({ expiresAt: ahead(2 * DAY), own: { at: ago(3 * DAY - 2000) } });
  });

  it("B3: past the pass's end it is never ok: not known, the own good run's or the row's, whichever; an own sign-out stays missing", () => {
    const ended = node([PASS]);
    ownRun(ended.store, NOW - 5 * DAY, true, NOW - HOUR);
    expect(row(look(ended), "sign-in:pgcmls").state).toBe("unknown");
    // A profile with no refresh: a recent visit and an end that has passed.
    const plain = config([WIRED]);
    const f = facts(plain, { profiles: [{ id: "wired", auth: "signed_in", checkedAt: ago(HOUR), expiresAt: ago(HOUR) }] });
    expect(row(f, "sign-in:wired").state).toBe("unknown");
    expect(row(facts(plain, { profiles: [{ id: "wired", auth: "signed_in", checkedAt: ago(HOUR), expiresAt: ahead(HOUR) }] }), "sign-in:wired").state).toBe("ok");
    const out = node([PASS]);
    ownRun(out.store, NOW - HOUR, false, null, "login_required");
    expect(row(look(out), "sign-in:pgcmls")).toMatchObject({ state: "missing", looked_at: ago(HOUR) });
  });

  it("B4: a later failed run of its own after the good one is not an ok; with no end told, the old two-day limit holds", () => {
    const n = node([PASS]);
    ownRun(n.store, NOW - 5 * HOUR, true, NOW + 2 * DAY);
    ownRun(n.store, NOW - HOUR, false);
    expect(row(look(n), "sign-in:pgcmls").state).toBe("unknown");
    const noEnd = node([PASS]);
    ownRun(noEnd.store, NOW - 3 * DAY, true, null);
    expect(row(look(noEnd), "sign-in:pgcmls").state).toBe("unknown");
    const recent = node([PASS]);
    ownRun(recent.store, NOW - 3 * HOUR, true, null);
    expect(row(look(recent), "sign-in:pgcmls").state).toBe("ok");
  });

  it("B5: a profile with no refresh is told nothing by a hold document: its row is its own, and the hand-over leaves it as it was", () => {
    const n = node([WIRED]);
    n.state.seed("wired", { ...EMPTY_STATE(), refresh: { ranAt: NOW - HOUR, nextDue: NOW + HOUR, expiresAt: null } });
    expect(n.store.keepalive("wired")).toMatchObject({ last_at: null, last_result: null });
    expect(n.registry.status().profiles.find((p) => p.id === "wired")).toMatchObject({ auth: "unknown", auth_checked_at: null });
  });

  it("B6: ownRefreshLook alone: a row followed by its run's event is own, one with no event near is not; the pass's end is read from the event's words", () => {
    const row = { last_at: ago(3 * HOUR), last_result: "ok", expires_at: ahead(DAY) };
    const event = (at: string, level = "info", msg = "x: renewed, expires 2026-12-26T04:59:59.000Z (5ms)") => ({ at, level, msg });
    expect(ownRefreshLook(row, [event(ago(3 * HOUR - 2000))], "x")).toEqual({ rowIsOwn: true, good: { at: ago(3 * HOUR - 2000), expiresAt: "2026-12-26T04:59:59.000Z" } });
    expect(ownRefreshLook(row, [event(ago(30 * HOUR))], "x")).toMatchObject({ rowIsOwn: false });
    expect(ownRefreshLook(row, [event(ago(HOUR))], "x")).toMatchObject({ rowIsOwn: false });
    expect(ownRefreshLook(row, [event(ago(3 * HOUR - 1000), "warn")], "x")).toEqual({ rowIsOwn: true, good: null });
    expect(ownRefreshLook({ last_at: null, last_result: null, expires_at: null }, [], "x")).toEqual({ rowIsOwn: false, good: null });
  });
});

describe("3: a program's look", () => {
  it("B7: the sample keeps the store's time and says so; the daemon's gatherer takes the look's time (loginLookedAt, tested with the service)", () => {
    const dir = mkdtempSync(join(tmpdir(), "th1b-"));
    try {
      writeFileSync(join(dir, "profiles.yaml"), yaml(docFor("linuxbox", [WIRED])));
      const made = new Store(join(dir, "made.sqlite"));
      made.close();
      const out = JSON.parse(execFileSync("node", [resolve("scripts/this-machine-sample.mjs"), "--config", join(dir, "profiles.yaml"), "--store", join(dir, "made.sqlite"), "--now", "2026-12-24T18:00:00Z"], { encoding: "utf8" }));
      expect(out.sample).toMatchObject({ programs_looked_at: "store_change", peers_govern: "left_out" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("4: what this machine does not do by its config is seen, not gone", () => {
  const closed = (more: object = {}) => ({ ...PASS, ...more });
  it("B8: renews_here false, a closed site: not_here, nobody's, with what fails and where it is read instead; counted by itself, not for him nor the manager", () => {
    const cfg = config([{ ...PASS, refresh: { ...PASS.refresh, renews_here: false } }, WIRED], "linuxbox", (doc) => {
      doc.holds = { enabled: true, identities: ["anon", "pgcmls"], prefer: { pgcmls: "mini" }, peers: ["mini", "linuxbox"] };
    });
    const f = facts(cfg);
    expect(row(f, "sign-in:pgcmls")).toMatchObject({ state: "not_here", who: "nobody", for_you: false, needed_when: null, read_instead: "mini" });
    expect(row(f, "sign-in:pgcmls").fails.length).toBeGreaterThan(20);
    const answer = lookAtMachine(f);
    expect(answer.rows.map((r) => r.id)).toContain("sign-in:pgcmls");
    expect(answer.counts.not_here).toBe(answer.rows.filter((r) => r.state === "not_here").length);
    expect(answer.counts.not_here).toBeGreaterThanOrEqual(1);
    expect(answer.counts.for_you + answer.counts.for_manager + answer.counts.not_known + answer.counts.only_if_other_off + answer.counts.ok + answer.counts.not_here).toBe(answer.rows.length);
    // It sorts after everything that is somebody's.
    expect(answer.rows.at(-1)!.id).toBe("sign-in:pgcmls");
    const shut = facts(config([{ ...WIRED, sites_closed_here: ["wired.com"] }]));
    expect(row(shut, "sign-in:wired")).toMatchObject({ state: "not_here", who: "nobody" });
    void closed;
  });

  it("B9: a source the machine refuses (`refuses_here`) is one row of its own, on the front page and on a further page, unless its profile's own row already says it", () => {
    const sources = (profile: string) => [{ id: "bbj", label: "Baltimore Business Journal", profile, url: "https://www.bizjournals.com/baltimore/", refuses_here: true }];
    const cfg = config([WIRED, { id: "bizjournals", class: "subs", cdp_port: 7718, domains: ["bizjournals.com"], keepalive: { every: "3d", url: "https://www.bizjournals.com/" } }], "linuxbox", (doc) => {
      doc.front_page = { api_key: "env:TH1B_FP_KEY", sources: [{ id: "wired", label: "WIRED", profile: "wired", url: "https://www.wired.com/", refuses_here: true }] };
      doc.pages = [{ id: "localnews", path: "/localnews", label: "Local news", sources: sources("bizjournals") }];
    });
    const f = facts(cfg);
    expect(row(f, "source:front:wired")).toMatchObject({ kind: "source", state: "not_here", what: "WIRED stories on the front page", read_instead: null });
    expect(row(f, "source:localnews:bbj")).toMatchObject({ state: "not_here", what: "Baltimore Business Journal stories on Local news" });
    expect(row(f, "source:localnews:bbj").fails).toBe("Baltimore Business Journal stories on Local news are not read on this machine.");
    // The profile's own row says it already: no second row for the same loss.
    const twice = facts(config([{ ...WIRED, sites_closed_here: ["wired.com"] }], "linuxbox", (doc) => {
      doc.front_page = { api_key: "env:TH1B_FP_KEY", sources: [{ id: "wired", label: "WIRED", profile: "wired", url: "https://www.wired.com/" }] };
    }));
    expect(allRows(twice).some((r) => r.id.startsWith("source:"))).toBe(false);
    expect(row(twice, "sign-in:wired").state).toBe("not_here");
  });
});

describe("5: account pages the config leaves out", () => {
  it("B10: one row for the manager with the number, not one for each and not none", () => {
    const some = lookAtMachine(facts(config([WIRED], "linuxbox", (doc) => (doc.payments = { pages: ["nous:billing"] }))));
    const one = some.rows.filter((r) => r.id === "account:pages_left_out");
    expect(one).toHaveLength(1);
    expect(one[0]).toMatchObject({ state: "not_here", who: "manager", for_you: false, kind: "account" });
    expect(one[0]!.what).toMatch(/^\d+ account pages are not read on this machine$/);
    expect(allRows(facts(config([WIRED], "linuxbox", (doc) => (doc.payments = { pages: [] })))).filter((r) => r.id === "account:pages_left_out")).toHaveLength(1);
    // Every page switched on: nothing is left out.
    expect(allRows(facts(config([WIRED], "linuxbox", (doc) => (doc.payments = { pages: true })))).some((r) => r.id === "account:pages_left_out")).toBe(false);
  });
});

describe("6: skipped profiles are counted", () => {
  it("B11: a profile nothing keeps alive, nothing has visited, nothing uses is counted under not_needed, not listed", () => {
    const idle = { id: "chatgpt", class: "subs", cdp_port: 7716, domains: ["chatgpt.com"] };
    const answer = lookAtMachine(facts(config([WIRED, idle])));
    expect(answer.rows.some((r) => r.id === "sign-in:chatgpt")).toBe(false);
    expect(row(facts(config([WIRED, idle])), "sign-in:chatgpt").state).toBe("not_needed");
    const without = lookAtMachine(facts(config([WIRED])));
    expect(answer.counts.not_needed).toBe(without.counts.not_needed + 1);
  });
});

describe("7: what only another node can run", () => {
  const cfg = () => config([WIRED], "linuxbox", (doc) => (doc.holds = { enabled: true, identities: ["anon", "wired"], prefer: {}, peers: ["mini", "linuxbox"] }));
  it("B12: a name the peer governs that this config does not is one manager's row each, 'only <node> can run this'; names of its own profiles and governed identities are not repeated", () => {
    const f = facts(cfg(), { peers: [{ node: "mini", names: ["anon", "job-payments", "seat-claude", "wired", "tapesearch"], at: ago(HOUR) }] });
    const rows = allRows(f).filter((r) => r.kind === "peer");
    expect(rows.map((r) => r.id).sort()).toEqual(["peer:mini:job-payments", "peer:mini:seat-claude", "peer:mini:tapesearch"]);
    for (const r of rows) expect(r).toMatchObject({ who: "manager", for_you: false, state: "missing", looked_at: ago(HOUR) });
    expect(row(f, "peer:mini:job-payments").what).toBe("The payments job: only mini can run this");
    expect(row(f, "peer:mini:seat-claude").what).toBe("The claude seat: only mini can run this");
    expect(lookAtMachine(f).counts.for_manager).toBeGreaterThanOrEqual(3);
  });

  it("B13: a peer whose list was never read is one row 'not known'; with none given (the sample) there is nothing", () => {
    const f = facts(cfg(), { peers: [{ node: "mini", names: null, at: null }] });
    expect(allRows(f).filter((r) => r.kind === "peer")).toHaveLength(1);
    expect(row(f, "peer:mini:not_known")).toMatchObject({ state: "unknown", who: "manager", looked_at: null });
    expect(allRows(facts(cfg())).some((r) => r.kind === "peer")).toBe(false);
  });
});

describe("TH1c: what an 'ok' needs", () => {
  const kept = (extra: object = {}, keepalive: object = {}) => ({ id: "tapesearch", class: "subs", cdp_port: 7716, domains: ["tapesearch.com"], keepalive: { every: "5d", url: "https://www.tapesearch.com/", ...keepalive }, ...extra });
  const signedIn = (id: string) => [{ id, auth: "signed_in" as const, checkedAt: ago(HOUR) }];

  it("C1: a keep-alive with nothing to look for proves the page opened, not the sign-in: unknown, with that said; decided by the config, not by an event", () => {
    const rowOf = (keepalive: object) => row(facts(config([kept({}, keepalive)]), { profiles: signedIn("tapesearch") }), "sign-in:tapesearch");
    expect(rowOf({})).toMatchObject({ state: "unknown", reason: "opens, sign-in not confirmed" });
    expect(rowOf({ signed_in_when: "#account", calibrated: false })).toMatchObject({ state: "unknown", reason: "opens, sign-in not confirmed" });
    expect(rowOf({ signed_in_when: "#account" })).toMatchObject({ state: "ok", reason: null });
    // A sign-out is still said, and a stale visit has another reason (none of this one).
    const out = row(facts(config([kept({}, {})]), { profiles: [{ id: "tapesearch", auth: "login_required", checkedAt: ago(HOUR) }] }), "sign-in:tapesearch");
    expect(out).toMatchObject({ state: "missing", reason: null });
    const old = row(facts(config([kept({}, {})]), { profiles: [{ id: "tapesearch", auth: "signed_in", checkedAt: ago(30 * DAY) }] }), "sign-in:tapesearch");
    expect(old).toMatchObject({ state: "unknown", reason: null });
    // A pass has its own proof, the run: not asked for a marker.
    const pass = node([PASS]);
    ownRun(pass.store, NOW - HOUR, true, NOW + DAY);
    expect(row(look(pass), "sign-in:pgcmls")).toMatchObject({ state: "ok", reason: null });
  });

  it("C2: a profile a route opens is wanted though nothing keeps it alive and nothing has visited it; one nothing uses is still not listed", async () => {
    await loadEngines();
    expect(routeProfiles()).toContain("tapesearch");
    expect(routeProfiles()).not.toContain("anon");
    const bare = { id: "tapesearch", class: "subs", cdp_port: 7716, domains: ["tapesearch.com"] };
    const none = facts(config([bare]));
    expect(row(none, "sign-in:tapesearch").state).toBe("not_needed");
    const used = facts(config([bare]), { routeProfiles: routeProfiles() });
    expect(row(used, "sign-in:tapesearch")).toMatchObject({ state: "unknown", looked_at: null });
    expect(lookAtMachine(used).rows.map((r) => r.id)).toContain("sign-in:tapesearch");
  });

  it("C3: a good browse call proves Claude Code's sign-in, a plan-limits reading Codex's; hermes has no check and says so; the newest proof is taken", () => {
    const program = (surface: string, more: object) => row(facts(config([WIRED]), { programs: [{ surface, found: true, signedOut: null, lookedAt: null, since: null, ...more }] }), `program:${surface}:signed_in`);
    expect(program("claude-code", { proofAt: ago(2 * HOUR) })).toMatchObject({ state: "ok", looked_at: ago(2 * HOUR) });
    expect(program("codex", { proofAt: ago(DAY), lookedAt: ago(3 * DAY), signedOut: false })).toMatchObject({ state: "ok", looked_at: ago(DAY) });
    expect(program("claude-code", { proofAt: ago(20 * DAY) }).state).toBe("unknown");
    expect(program("claude-code", {}).state).toBe("unknown");
    expect(program("hermes", {})).toMatchObject({ state: "unknown", reason: "only a question can tell" });
    expect(program("codex", { signedOut: true, since: ago(DAY), lookedAt: ago(HOUR), proofAt: ago(2 * DAY) })).toMatchObject({ state: "missing" });
    // The newest that says anything decides: the sign-out found a day ago and a browse call that worked since is signed in again; one older than the look says nothing against it.
    expect(program("claude-code", { signedOut: true, since: ago(DAY), lookedAt: ago(DAY), proofAt: ago(HOUR) })).toMatchObject({ state: "ok", looked_at: ago(HOUR) });
    expect(program("claude-code", { signedOut: true, since: ago(DAY), lookedAt: ago(HOUR), proofAt: ago(DAY) })).toMatchObject({ state: "missing", looked_at: ago(HOUR) });
    expect(program("claude-code", { signedOut: true, since: ago(DAY), lookedAt: ago(HOUR), proofAt: ago(HOUR) })).toMatchObject({ state: "missing" });
    // The proof is read from the events of the store, each surface from its own.
    const store = new Store(":memory:");
    store.appendEvent({ level: "info", type: "browse.completed", msg: "effort 2 (m): 3 steps", at: ago(5 * HOUR) });
    store.appendEvent({ level: "warn", type: "websearch.completed", msg: "effort 2 (m): 1 steps", at: ago(3 * HOUR) });
    store.appendEvent({ level: "info", type: "payments.program_limits", msg: "codex: 2 windows read from the program, kept for 1 plan", at: ago(4 * HOUR) });
    store.appendEvent({ level: "info", type: "payments.program_limits", msg: "opencode: 2 windows read from the program, kept for 1 plan", at: ago(HOUR) });
    expect(programProofAt(store, "claude-code")).toBe(ago(3 * HOUR));
    expect(programProofAt(store, "codex")).toBe(ago(4 * HOUR));
    // A failed reading is written with the same type and the same first word, and is no proof, even as the newest event.
    store.appendEvent({ level: "warn", type: "payments.program_limits", msg: "codex: not read (error)", at: ago(10 * 60_000) });
    expect(programProofAt(store, "codex")).toBe(ago(4 * HOUR));
    expect(programProofAt(store, "hermes")).toBeNull();
    expect(programProofAt(store, "opencode")).toBeNull();
  });

  it("C6: google's account page leads to a sign-in page when signed out: its visit proves the sign-in with no marker; a site that only shows 'log in' does not", () => {
    const google = { id: "google", class: "subs", cdp_port: 7717, login: "google", domains: ["myaccount.google.com"], grant_sessions: false, keepalive: { every: "5d", url: "https://myaccount.google.com/" } };
    const f = facts(config([google, kept()]), { profiles: [...signedIn("google"), ...signedIn("tapesearch")] });
    expect(row(f, "sign-in:google")).toMatchObject({ state: "ok", reason: null });
    expect(row(f, "sign-in:tapesearch")).toMatchObject({ state: "unknown", reason: "opens, sign-in not confirmed" });
    // Another profile's address on a Google host is not that page.
    const other = { ...google, id: "gemini2", cdp_port: 7718, login: "google", google_product: "gemini", domains: ["gemini.google.com"], keepalive: { every: "5d", url: "https://gemini.google.com/app" } };
    expect(row(facts(config([other]), { profiles: signedIn("gemini2") }), "sign-in:gemini2").state).toBe("unknown");
  });

  it("C4: a sign-in recipe's run writes the same row and the same event as the pass's renewal, told apart by the recipe's name: it is no good pass", () => {
    const both = { ...PASS, sign_in: { recipe: "condenast" }, login_urls: ["https://id.condenast.com/*"] };
    const n = node([both]);
    // The sign-in recipe ran and worked: the row is ok, the event is info, but it is not the renewal.
    n.store.setKeepalive({ profile: "pgcmls", mode: "recipe", last_at: ago(HOUR), last_result: "ok", next_at: ahead(HOUR), expires_at: ahead(DAY) });
    n.store.appendEvent({ level: "info", profile: "pgcmls", type: "refresh.completed", msg: `condenast: signed in, expires ${ahead(DAY)} (900ms)`, at: ago(HOUR - 2000) });
    expect(n.registry.status().profiles.find((p) => p.id === "pgcmls")).toMatchObject({ auth: "signed_in" });
    const f = look(n);
    expect(row(f, "sign-in:pgcmls")).toMatchObject({ state: "unknown", looked_at: null });
    // The renewal itself, an hour after: that is.
    ownRun(n.store, NOW - 10 * 60_000, true, NOW + DAY);
    expect(row(look(n), "sign-in:pgcmls").state).toBe("ok");
    expect(ownRefreshLook({ last_at: ago(HOUR), last_result: "ok", expires_at: null }, [{ at: ago(HOUR - 2000), level: "info", msg: "condenast: signed in" }], "pgcmls-nytimes")).toEqual({ rowIsOwn: false, good: null });
  });

  it("C5: the account pages the config leaves out are read on the node that does it, while it is on", () => {
    const cfg = config([WIRED], "linuxbox", (doc) => {
      doc.payments = { pages: [] };
      doc.holds = { enabled: true, identities: ["anon", "job-payments"], prefer: { "job-payments": "mini" }, peers: ["mini", "linuxbox"] };
    });
    expect(row(facts(cfg), "account:pages_left_out")).toMatchObject({ read_instead: "mini", fails: "Those accounts' plan and balance figures are read on mini while it is on; with it off they stand still." });
    expect(row(facts(config([WIRED], "linuxbox", (doc) => (doc.payments = { pages: [] }))), "account:pages_left_out").fails).toBe("Those accounts' plan and balance figures are not read on this machine.");
  });
});

describe("what must not be in it", () => {
  it("P1: the new rows carry no address, login, port or path", () => {
    const f = facts(config([WIRED], "linuxbox", (doc) => (doc.payments = { pages: [] })), { peers: [{ node: "mini", names: ["job-payments", "seat-claude"], at: ago(HOUR) }, { node: "omarchy", names: null, at: null }] });
    expect(privacyLeaks(JSON.stringify(lookAtMachine(f)))).toEqual([]);
  });
});
