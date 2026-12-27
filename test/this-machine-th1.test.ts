/**
 * Card TH1 (24 December 2026), slice 1: `GET /api/this-machine` lists what this machine lacks, from what the daemon already holds. Everything here is in memory: a made-up facts
 * object, example names, no site, no peer, no key store.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolve } from "node:path";
import Fastify from "fastify";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";
import { registerThisMachineRoute } from "../src/api/this-machine.ts";
import { readerRoute } from "../src/api/identity.ts";
import { parseConfig } from "../src/config/load.ts";
import { siteName } from "../src/failing/names.ts";
import { DIRECT_READS } from "../src/node-keys/names.ts";
import { PROGRAM_SURFACES } from "../src/programs/ids.ts";
import { SEAT_SITES } from "../src/seats/catalog.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { allRows, lookAtMachine, privacyLeaks, type Facts, type Row } from "../src/this-machine/look.ts";
import { KEY_FAILS, PROFILE_FAILS, profileFails, SEAT_FAILS, SURFACE_FAILS } from "../src/this-machine/things.ts";
import { baseConfig, yaml } from "./helpers.ts";

const NOW = Date.parse("2026-12-24T18:00:00.000Z");
const ago = (ms: number): string => new Date(NOW - ms).toISOString();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function config(mutate: (doc: any) => void = () => {}) {
  const doc = baseConfig() as any;
  doc.node = "linuxbox";
  doc.profiles = [
    doc.profiles[0],
    { id: "nytimes", class: "subs", cdp_port: 7711, domains: ["nytimes.com"], secrets: { username: "env:TH1_NYT_USER", password: "env:TH1_NYT_PASSWORD" }, keepalive: { signed_in_when: "#account", every: "3d", url: "https://www.nytimes.com/account" } },
    { id: "runpod", class: "subs", cdp_port: 7712, domains: ["runpod.io"], keepalive: { signed_in_when: "#account", every: "5d", url: "https://console.runpod.io/" } },
    { id: "wired", class: "subs", cdp_port: 7713, domains: ["wired.com"], enabled: false, keepalive: { signed_in_when: "#account", every: "3d", url: "https://www.wired.com/" } },
  ];
  mutate(doc);
  return parseConfig(yaml(doc));
}

function facts(more: Partial<Facts> = {}, mutate?: (doc: any) => void): Facts {
  return {
    now: NOW,
    config: config(mutate),
    keys: { here: { TH1_NYT_USER: true, TH1_NYT_PASSWORD: false }, at: NOW - 60_000, store: null },
    gogClient: null,
    profiles: [
      { id: "nytimes", auth: "signed_in", checkedAt: ago(HOUR) },
      { id: "runpod", auth: "login_required", checkedAt: ago(30 * DAY) },
    ],
    programs: [{ surface: "codex", found: true, signedOut: false, lookedAt: ago(HOUR), since: null }],
    webSeats: true,
    seats: [
      { site: "claude.ai", signedOut: true, since: ago(2 * DAY), lastAt: ago(HOUR), readAt: ago(3 * DAY), refused: false },
      { site: "chatgpt.com", signedOut: false, since: null, lastAt: null, readAt: ago(2 * HOUR), refused: false },
    ],
    pages: [],
    accounts: [],
    paired: true,
    chromeFound: true,
    windows: { headless: false, configured: false, desktop: true, since: null },
    extension: { reachedAt: ago(HOUR), lostAt: null, lostSince: null },
    heldBy: {},
    heldBasis: "holds",
    attention: [],
    failing: [],
    ...more,
  };
}
/** The route's answer with the facts it was made from, so a test can also read the rows the route leaves out (`not_needed`). */
const looked = (f: Facts) => Object.assign(lookAtMachine(f), { facts: f });
const row = (look: { facts: Facts }, id: string): Row => allRows(look.facts).find((r) => r.id === id) ?? (() => { throw new Error(`no row ${id}`); })();

describe("the table: a name, a program, a seat site or a profile added without its words fails here", () => {
  it("T1: every name the daemon reads by itself, every program surface and every seat site has its line", () => {
    for (const read of DIRECT_READS) expect(KEY_FAILS[read.name], `${read.name} has no line in KEY_FAILS`).toBeTruthy();
    for (const surface of PROGRAM_SURFACES) expect(SURFACE_FAILS[surface as keyof typeof SURFACE_FAILS], `${surface} has no line in SURFACE_FAILS`).toBeTruthy();
    for (const site of SEAT_SITES) expect(SEAT_FAILS[site], `${site} has no line in SEAT_FAILS`).toBeTruthy();
    for (const name of Object.keys(KEY_FAILS)) expect(DIRECT_READS.some((read) => read.name === name), `${name} is in KEY_FAILS and is no direct read`).toBe(true);
  });

  it("T2: every subscription profile of the example config has its own sentence of what he would miss, and none is the old line that fits them all", () => {
    const example = parse(readFileSync(resolve("config/profiles.example.yaml"), "utf8")) as { profiles: { id: string; class: string }[] };
    const subs = example.profiles.filter((p) => p.class === "subs").map((p) => p.id);
    expect(subs.filter((id) => PROFILE_FAILS[id] === undefined), "a profile without its sentence in PROFILE_FAILS").toEqual([]);
    expect(subs.filter((id) => siteName(id, { front_page: null }) === null), "a profile with no plain name: add it to SITES in failing/names.ts").toEqual([]);
    const sentences = subs.map((id) => PROFILE_FAILS[id]!);
    expect(new Set(sentences).size, "two profiles with the same sentence").toBe(sentences.length);
    for (const sentence of [...sentences, PROFILE_FAILS["gsearch"]!, PROFILE_FAILS["iarchive"]!]) expect(sentence).not.toMatch(/a page source, a tap, a client's fetch|empty or refused here/);
    // A profile outside the table is still said by its plain name, never by that line.
    expect(profileFails("nowhere", "Nowhere News")).toBe("Nowhere News pages that need its sign-in are empty or refused on this machine.");
  });

});

describe("the state of a row", () => {
  it("S1: a name this machine lacks is missing, one it has is ok, one it does not use is not_needed; the look's time is on the row", () => {
    const look = looked(facts());
    expect(row(look, "key:TH1_NYT_USER")).toMatchObject({ state: "ok", who: "press", looked_at: ago(60_000) });
    expect(row(look, "key:TH1_NYT_PASSWORD")).toMatchObject({ state: "missing", who: "press" });
    expect(row(look, "key:GEMINI_API_KEY")).toMatchObject({ state: "not_needed" });
    expect(row(look, "key:TH1_NYT_USER").what).not.toMatch(/=/);
  });

  it("S2: no look yet, or a look gone old, is unknown for every name: never missing", () => {
    for (const keys of [null, { here: { TH1_NYT_USER: false }, at: null, store: null }, { here: { TH1_NYT_USER: false }, at: NOW - HOUR, store: null }] as Facts["keys"][]) {
      const look = looked(facts({ keys }));
      expect(row(look, "key:TH1_NYT_USER").state).toBe("unknown");
    }
  });

  it("S3: the RunPod case: a profile whose last word was `login_required` a month ago is unknown, not signed out; fresh it is missing; a signed in one is ok; a disabled one is not_needed", () => {
    expect(row(looked(facts()), "sign-in:runpod")).toMatchObject({ state: "unknown", looked_at: ago(30 * DAY) });
    const fresh = looked(facts({ profiles: [{ id: "nytimes", auth: "signed_in", checkedAt: ago(HOUR) }, { id: "runpod", auth: "login_required", checkedAt: ago(2 * HOUR) }] }));
    expect(row(fresh, "sign-in:runpod").state).toBe("missing");
    expect(row(fresh, "sign-in:nytimes")).toMatchObject({ state: "ok", who: "at_machine" });
    expect(row(fresh, "sign-in:wired").state).toBe("not_needed");
  });

  it("S4: a profile with no visit known, or whose page never rendered (`unknown`), or `n/a`, is unknown", () => {
    for (const profiles of [[], [{ id: "nytimes", auth: "unknown" as const, checkedAt: ago(HOUR) }], [{ id: "nytimes", auth: "n/a" as const, checkedAt: null }]]) {
      expect(row(looked(facts({ profiles })), "sign-in:nytimes").state).toBe("unknown");
    }
  });

  it("S5: a profile's rhythm is its own: five days between visits is not unknown after three", () => {
    const look = looked(facts({ profiles: [{ id: "runpod", auth: "signed_in", checkedAt: ago(3 * DAY) }] }));
    expect(row(look, "sign-in:runpod").state).toBe("ok");
    const late = looked(facts({ profiles: [{ id: "runpod", auth: "signed_in", checkedAt: ago(11 * DAY) }] }));
    expect(row(late, "sign-in:runpod").state).toBe("unknown");
  });

  it("S6: a seat site signed out is missing since when it began; a reading of the day is ok; none, or an old one, is unknown; without web seats it is not_needed", () => {
    const look = looked(facts());
    expect(row(look, "seat:claude.ai")).toMatchObject({ state: "missing", since: ago(2 * DAY), looked_at: ago(HOUR) });
    expect(row(look, "seat:chatgpt.com").state).toBe("ok");
    expect(row(look, "seat:gemini.google.com").state).toBe("unknown");
    expect(row(looked(facts({ webSeats: false })), "seat:chatgpt.com").state).toBe("not_needed");
  });

  it("S6b: a sign-out grows old like any look: sighted longer ago than two rounds, it is unknown, not missing", () => {
    const seat = (lastAt: string, extra: Partial<Facts["seats"][number]> = {}, mutate?: (doc: any) => void) =>
      row(looked(facts({ seats: [{ site: "claude.ai", signedOut: true, since: ago(30 * DAY), lastAt, readAt: null, refused: false, ...extra }] }, mutate)), "seat:claude.ai");
    expect(seat(ago(HOUR)).state).toBe("missing");
    expect(seat(ago(3 * DAY))).toMatchObject({ state: "unknown", since: null, looked_at: ago(3 * DAY) });
    // Its own rhythm: on a three-day round the same sighting is still a look.
    expect(seat(ago(3 * DAY), {}, (doc) => (doc.seats = { read_every_days: 3 })).state).toBe("missing");
  });

  it("S6c: a good reading stands for the seat's own rounds, from the config: three days old is not known on the daily round and ok on a three-day one; a refused reading says nothing", () => {
    const seat = (readAt: string, extra: Partial<Facts["seats"][number]> = {}, mutate?: (doc: any) => void) =>
      row(looked(facts({ seats: [{ site: "chatgpt.com", signedOut: false, since: null, lastAt: null, readAt, refused: false, ...extra }] }, mutate)), "seat:chatgpt.com");
    expect(seat(ago(3 * DAY)).state).toBe("unknown");
    expect(seat(ago(3 * DAY), {}, (doc) => (doc.seats = { read_every_days: 3 })).state).toBe("ok");
    expect(seat(ago(5 * DAY), {}, (doc) => (doc.seats = { read_every_days: 3 })).state).toBe("ok");
    expect(seat(ago(7 * DAY), {}, (doc) => (doc.seats = { read_every_days: 3 })).state).toBe("unknown");
    expect(seat(ago(2 * HOUR), { refused: true }).state).toBe("unknown");
  });

  it("S7: a program is found or not; signed in only on a look of its own that is not old; a program not found has no sign-in to look at", () => {
    expect(row(looked(facts()), "program:codex:found").state).toBe("ok");
    expect(row(looked(facts()), "program:codex:signed_in").state).toBe("ok");
    const out = looked(facts({ programs: [{ surface: "codex", found: true, signedOut: true, lookedAt: ago(HOUR), since: ago(2 * DAY) }] }));
    expect(row(out, "program:codex:signed_in")).toMatchObject({ state: "missing", since: ago(2 * DAY) });
    const old = looked(facts({ programs: [{ surface: "codex", found: true, signedOut: true, lookedAt: ago(20 * DAY), since: null }] }));
    expect(row(old, "program:codex:signed_in").state).toBe("unknown");
    const gone = looked(facts({ programs: [{ surface: "hermes", found: false, signedOut: null, lookedAt: null, since: null }] }));
    expect(row(gone, "program:hermes:found").state).toBe("missing");
    expect(row(gone, "program:hermes:signed_in").state).toBe("unknown");
    expect(row(looked(facts({ programs: [{ surface: "codex", found: true, signedOut: null, lookedAt: null, since: null }] })), "program:codex:signed_in").state).toBe("unknown");
  });

  it("S8: the key store, the pairing and Chrome: answers are ok or missing; no look is unknown; an unpaired node whose config has no bridge is not_needed", () => {
    const base = looked(facts());
    expect(row(base, "system:key_store").state).toBe("ok");
    expect(row(base, "system:chrome").state).toBe("ok");
    expect(row(base, "system:bridge").state).toBe("not_needed");
    const bad = looked(facts({ keys: { here: {}, at: NOW - 1000, store: "locked" }, chromeFound: false }));
    expect(row(bad, "system:key_store").state).toBe("missing");
    expect(row(bad, "system:chrome").state).toBe("missing");
    const unasked = looked(facts({ keys: null, chromeFound: null, paired: null }));
    expect(row(unasked, "system:key_store").state).toBe("unknown");
    expect(row(unasked, "system:chrome").state).toBe("unknown");
    // Card DH1: Chromes without windows beside a desktop, unless the config means it or no desktop is there.
    const windows = (w: Facts["windows"]) => row(looked(facts({ windows: w })), "system:windows");
    expect(windows({ headless: false, configured: false, desktop: true, since: null })).toMatchObject({ state: "ok", who: "manager" });
    expect(windows({ headless: true, configured: false, desktop: true, since: ago(HOUR) })).toMatchObject({ state: "missing", since: ago(HOUR) });
    expect(windows({ headless: true, configured: true, desktop: true, since: null }).state).toBe("not_needed");
    expect(windows({ headless: true, configured: false, desktop: false, since: null }).state).toBe("not_needed");
    expect(windows(null).state).toBe("unknown");
    const withBridge = (paired: boolean | null) => looked(facts({ paired }, (doc) => (doc.seats = { bridge: { project_id: "p", api_key: "env:TH1_BRIDGE_KEY", take_requests: false } })));
    expect(row(withBridge(true), "system:bridge").state).toBe("ok");
    expect(row(withBridge(false), "system:bridge")).toMatchObject({ state: "missing", who: "press" });
    expect(row(withBridge(null), "system:bridge").state).toBe("unknown");
  });

  it("S9: the Payments accounts of his own Chrome: out where a fresh page said signed_out, ok where one said ok, unknown where the pages said nothing either way or are old; another node's visit says nothing", () => {
    const pages = (code: string, at: string, node: string | null = "linuxbox") => ({ pages: [{ pageId: "nous:billing", lastAt: at, code, node }] });
    const only = (mutate = (doc: any) => (doc.payments = { pages: ["nous:billing"] })) => mutate;
    const id = "account:nous:nousresearch.com";
    expect(row(looked(facts(pages("signed_out", ago(HOUR)), only())), id).state).toBe("missing");
    expect(row(looked(facts(pages("ok", ago(HOUR)), only())), id).state).toBe("ok");
    expect(row(looked(facts(pages("not_on_page", ago(HOUR)), only())), id).state).toBe("unknown");
    expect(row(looked(facts(pages("signed_out", ago(9 * DAY)), only())), id).state).toBe("unknown");
    expect(row(looked(facts(pages("ok", ago(HOUR), "mini"), only())), id).state).toBe("unknown");
    expect(row(looked(facts(pages("ok", ago(HOUR), null), only())), id).state).toBe("unknown");
    expect(looked(facts()).rows.some((r) => r.id.startsWith("account:") && r.id !== "account:pages_left_out")).toBe(false);
  });

  it("A1: the newest page that says anything decides, for each sign-in (the mini's real shapes of 24 December): an older signed_out does not beat a newer ok; OpenAI's two sign-ins are two rows", () => {
    const at = (hh: number, mm: number) => new Date(Date.parse("2026-12-24T00:00:00Z") + (hh * 60 + mm) * 60_000).toISOString();
    const page = (pageId: string, lastAt: string, code: string) => ({ pageId, lastAt, code, node: "linuxbox" });
    const look = looked(
      facts(
        {
          pages: [
            page("openai:platform-billing", at(16, 20), "ok"),
            page("openai:platform-analytics", at(10, 31), "signed_out"),
            page("openai:chatgpt-billing", at(10, 31), "signed_out"),
            page("fal:billing", at(16, 21), "ok"),
            page("fal:usage", at(10, 39), "signed_out"),
            page("anthropic:console-billing", at(10, 33), "signed_out"),
            page("anthropic:console-cost", at(10, 33), "not_on_page"),
          ],
        },
        (doc) => (doc.payments = { pages: ["openai:platform-billing", "openai:platform-analytics", "openai:chatgpt-billing", "fal:billing", "fal:usage", "anthropic:console-billing", "anthropic:console-cost"] }),
      ),
    );
    expect(row(look, "account:openai:openai.com")).toMatchObject({ state: "ok", looked_at: at(16, 20) });
    expect(row(look, "account:openai:chatgpt.com")).toMatchObject({ state: "missing", looked_at: at(10, 31) });
    expect(row(look, "account:fal:fal.ai")).toMatchObject({ state: "ok", looked_at: at(16, 21) });
    expect(row(look, "account:anthropic:claude.com")).toMatchObject({ state: "missing" });
    const missing = look.rows.filter((r) => r.kind === "account" && r.state === "missing").map((r) => r.id);
    expect(missing).toEqual(["account:anthropic:claude.com", "account:openai:chatgpt.com"]);
  });
});

describe("one voice for a fact", () => {
  it("V1: a row the dashboard already says names it in `seen_in`, and TH1 raises nothing of its own", () => {
    const look = looked(
      facts({
        profiles: [{ id: "runpod", auth: "login_required", checkedAt: ago(HOUR) }],
        attention: [{ id: "chal-1", profile: "runpod", since: ago(DAY) }, { id: "seat:signedout:claude.ai", profile: "claude.ai", since: ago(2 * DAY) }],
        failing: [{ kind: "sign-in", name: "runpod" }],
      }),
    );
    expect(row(look, "sign-in:runpod")).toMatchObject({ state: "missing", since: ago(DAY), seen_in: ["attention:chal-1", "failing:sign-in:runpod"] });
    expect(row(look, "seat:claude.ai").seen_in).toEqual(["attention:seat:signedout:claude.ai"]);
    expect(row(look, "key:TH1_NYT_USER").seen_in).toEqual([]);
  });
});

describe("remarks of the manager (24 December, 18:27Z)", () => {
  it("E1: the extension's connection is what the last call found: ok or missing with its time; old, or none, is unknown; not used here is not_needed", () => {
    const at = (extension: Facts["extension"], webSeats = true) => row(looked(facts({ extension, webSeats })), "system:extension");
    expect(at({ reachedAt: ago(HOUR), lostAt: null, lostSince: null })).toMatchObject({ state: "ok", looked_at: ago(HOUR) });
    expect(at({ reachedAt: ago(5 * HOUR), lostAt: ago(HOUR), lostSince: ago(3 * HOUR) })).toMatchObject({ state: "missing", since: ago(3 * HOUR), looked_at: ago(HOUR) });
    expect(at({ reachedAt: ago(HOUR), lostAt: ago(5 * HOUR), lostSince: null }).state).toBe("ok");
    expect(at({ reachedAt: ago(3 * DAY), lostAt: null, lostSince: null }).state).toBe("unknown");
    expect(at({ reachedAt: null, lostAt: null, lostSince: null })).toMatchObject({ state: "unknown", looked_at: null });
    expect(at({ reachedAt: null, lostAt: null, lostSince: null }, false).state).toBe("not_needed");
  });

  it("N1: a sign-in this machine is not meant to have is not_here (listed, nobody's), never missing: renewal is another's, the site is closed here, another node holds it is not that, see H1", () => {
    const signedOut = { profiles: [{ id: "nytimes", auth: "login_required" as const, checkedAt: ago(HOUR) }, { id: "runpod", auth: "login_required" as const, checkedAt: ago(HOUR) }] };
    const state = (f: Partial<Facts>, mutate?: (doc: any) => void, id = "nytimes") => row(looked(facts({ ...signedOut, ...f }, mutate)), `sign-in:${id}`).state;
    expect(state({})).toBe("missing");
    expect(state({}, (doc) => (doc.profiles[1].refresh = { recipe: "pgcmls-nytimes", margin: "6h", renews_here: false }))).toBe("not_here");
    expect(state({}, (doc) => (doc.profiles[1].sites_closed_here = ["nytimes.com"]))).toBe("not_here");
    expect(state({}, (doc) => (doc.profiles[1].sites_closed_here = ["example.org"]))).toBe("missing");
    expect(state({ heldBy: { nytimes: "mini" } })).toBe("missing");
  });

  it("M1: a row only the manager can do is listed after his own and marked not for you; the node line is such a row", () => {
    const named = looked(facts());
    expect(row(named, "system:node_named")).toMatchObject({ state: "ok", who: "manager", for_you: false });
    const nameless = looked(facts({}, (doc) => delete doc.node));
    expect(row(nameless, "system:node_named")).toMatchObject({ state: "missing", for_you: false });
    const i = nameless.rows.findIndex((r) => !r.for_you);
    expect(i).toBeGreaterThan(0);
    expect(nameless.rows.slice(i).every((r) => !r.for_you)).toBe(true);
    expect(nameless.rows.slice(0, i).every((r) => r.for_you)).toBe(true);
  });

  it("C1: the headline is three numbers (for you, for the manager, not known); on the dashboard is a fourth, not subtracted; ok and not needed are counted", () => {
    const look = looked(
      facts(
        { profiles: [{ id: "runpod", auth: "login_required", checkedAt: ago(HOUR) }], attention: [{ id: "chal-1", profile: "runpod", since: ago(DAY) }] },
        (doc) => delete doc.node,
      ),
    );
    const all = allRows(look.facts);
    const count = (test: (r: Row) => boolean) => all.filter(test).length;
    expect(look.counts.for_you).toBe(count((r) => r.state === "missing" && r.for_you));
    expect(look.counts.for_manager).toBe(1);
    expect(look.counts.not_known).toBe(count((r) => r.state === "unknown"));
    expect(look.counts.on_dashboard).toBe(1);
    expect(look.counts.for_you).toBeGreaterThanOrEqual(2);
    expect(look.counts.ok).toBe(count((r) => r.state === "ok"));
    expect(look.counts.not_needed).toBe(count((r) => r.state === "not_needed"));
  });
});

describe("the manager's five changes (24 December, 19:00Z)", () => {
  const signedOutAll = { profiles: [{ id: "nytimes", auth: "login_required" as const, checkedAt: ago(HOUR) }, { id: "runpod", auth: "login_required" as const, checkedAt: ago(HOUR) }] };

  it("H1: a sign-in another node holds keeps its true state, says needed_when, is listed after his own, and is counted by itself, not for him; renews_here false and a closed site stay not_needed", () => {
    const look = looked(facts({ ...signedOutAll, heldBy: { nytimes: "mini" }, heldBasis: "config_prefer" }));
    expect(row(look, "sign-in:nytimes")).toMatchObject({ state: "missing", needed_when: "mini", for_you: true });
    expect(row(look, "sign-in:runpod")).toMatchObject({ state: "missing", needed_when: null });
    const ids = look.rows.map((r) => r.id);
    expect(ids.indexOf("sign-in:runpod")).toBeLessThan(ids.indexOf("sign-in:nytimes"));
    // After every row of the owner's own that is not held elsewhere, before the manager's.
    const group = look.rows.map((r) => (r.for_you ? (r.needed_when ? 1 : 0) : 2));
    expect(group).toEqual([...group].sort((a, b) => a - b));
    expect(look.counts.only_if_other_off).toBe(1);
    const plain = looked(facts({ ...signedOutAll }));
    expect(look.counts.for_you).toBe(plain.counts.for_you - 1);
    expect(look.held_basis).toBe("config_prefer");
    expect(plain.held_basis).toBe("holds");
    const closed = looked(facts({ ...signedOutAll, heldBy: { nytimes: "mini" } }, (doc) => (doc.profiles[1].sites_closed_here = ["nytimes.com"])));
    expect(row(closed, "sign-in:nytimes")).toMatchObject({ state: "not_here", needed_when: null, who: "nobody", for_you: false });
    expect(closed.counts.only_if_other_off).toBe(0);
    // Signed in on the machine and held elsewhere too: ok, and not counted anywhere.
    const fine = looked(facts({ heldBy: { nytimes: "mini" } }));
    expect(row(fine, "sign-in:nytimes")).toMatchObject({ state: "ok", needed_when: "mini" });
    expect(fine.counts.only_if_other_off).toBe(0);
  });

  it("H2: with no daemon the sample reads what is held from the config's prefer, and says so", { timeout: 30_000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), "th1-prefer-"));
    try {
      const doc = baseConfig() as any;
      doc.node = "mini";
      doc.holds = { enabled: true, prefer: { newyorker: "linuxbox", anon: "mini" } };
      doc.profiles = [doc.profiles[0], { id: "newyorker", class: "subs", cdp_port: 7714, domains: ["newyorker.com"], keepalive: { every: "3d", url: "https://www.newyorker.com/" } }];
      writeFileSync(join(dir, "profiles.yaml"), yaml(doc));
      const made = new Store(join(dir, "made.sqlite"));
      await made.backupTo(join(dir, "copy.sqlite"));
      made.close();
      const out = JSON.parse(execFileSync("node", [resolve("scripts/this-machine-sample.mjs"), "--config", join(dir, "profiles.yaml"), "--store", join(dir, "copy.sqlite")], { encoding: "utf8" })) as ReturnType<typeof lookAtMachine>;
      expect(out.held_basis).toBe("config_prefer");
      expect(out.rows.find((r) => r.id === "sign-in:newyorker")).toMatchObject({ needed_when: "linuxbox", state: "unknown" });
      expect(out.rows.find((r) => r.id === "sign-in:anon")).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("G1: a program's sign-in has no daily rhythm: good for 14 days after the last good look, and the row says when; older it is not known", () => {
    const program = (days: number) => row(looked(facts({ programs: [{ surface: "codex", found: true, signedOut: false, lookedAt: ago(days * DAY), since: null }] })), "program:codex:signed_in");
    expect(program(13)).toMatchObject({ state: "ok", looked_at: ago(13 * DAY) });
    expect(program(18).state).toBe("unknown");
  });

  it("U1: a profile nothing keeps alive, nothing has visited and nothing in the config uses has no row; one that is kept alive, was visited, or is used (a front-page source, iarchive) has", () => {
    const withExtra = (more: any[], f: Partial<Facts> = {}, mutate?: (doc: any) => void) =>
      looked(facts(f, (doc) => {
        doc.profiles.push(...more);
        mutate?.(doc);
      }));
    const chatgpt = { id: "chatgpt", class: "subs", cdp_port: 7715, domains: ["chatgpt.com"] };
    const iarchive = { id: "iarchive", class: "subs", cdp_port: 7716, domains: ["archive.org"] };
    const kept = { id: "chatgpt", class: "subs", cdp_port: 7715, domains: ["chatgpt.com"], keepalive: { every: "3d", url: "https://chatgpt.com/" } };
    const ids = (look: { facts: Facts }) => allRows(look.facts).filter((r) => r.kind === "sign-in" && r.state !== "not_needed").map((r) => r.id);
    expect(ids(withExtra([chatgpt]))).not.toContain("sign-in:chatgpt");
    expect(ids(withExtra([iarchive]))).toContain("sign-in:iarchive");
    expect(ids(withExtra([kept]))).toContain("sign-in:chatgpt");
    expect(ids(withExtra([chatgpt], { profiles: [{ id: "chatgpt", auth: "signed_in", checkedAt: ago(HOUR) }] }))).toContain("sign-in:chatgpt");
    expect(ids(withExtra([chatgpt], {}, (doc) => (doc.front_page = { api_key: "env:TH1_FP_KEY", sources: [{ id: "chat", label: "Chat", profile: "chatgpt", url: "https://chatgpt.com/" }] })))).toContain("sign-in:chatgpt");
  });

  it("F1: a row says what he would miss in the words of the thing, not the line that fits them all", () => {
    const look = looked(facts());
    expect(row(look, "sign-in:wired").fails).toBe(PROFILE_FAILS["wired"]);
    expect(row(look, "sign-in:wired").fails).toBe("WIRED stories on the front page and when you tap one.");
    expect(row(look, "sign-in:nytimes").fails).toBe(PROFILE_FAILS["nytimes"] ?? profileFails("nytimes", "The New York Times"));
    expect(allRows(look.facts).filter((r) => /a page source, a tap|empty or refused here/.test(r.fails))).toEqual([]);
  });
});

describe("the manager's four rounds (24 December, 19:05Z)", () => {
  const sample = async (
    prepare: (dir: string, store: Store) => void,
    doc: (d: any) => void,
    flags: (dir: string) => string[] = () => [],
  ): Promise<ReturnType<typeof lookAtMachine> & { sample: { held_basis: string; pages_without_node: string } }> => {
    const dir = mkdtempSync(join(tmpdir(), "th1-round-"));
    try {
      const d = baseConfig() as any;
      d.node = "mini";
      doc(d);
      writeFileSync(join(dir, "profiles.yaml"), yaml(d));
      const made = new Store(join(dir, "made.sqlite"));
      prepare(dir, made);
      await made.backupTo(join(dir, "copy.sqlite"));
      made.close();
      return JSON.parse(
        execFileSync("node", [resolve("scripts/this-machine-sample.mjs"), "--config", join(dir, "profiles.yaml"), "--store", join(dir, "copy.sqlite"), "--now", "2026-12-24T18:00:00Z", ...flags(dir)], { encoding: "utf8" }),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const withPayments = (d: any) => (d.payments = { pages: ["nous:billing"] });

  it("N2: --pages-without-node: a page visit from before the node column is nobody's own by default (unknown), and this machine's with `own`; the answer says which", { timeout: 60_000 }, async () => {
    const visit = (_dir: string, store: Store) => store.notePaygPageVisit("nous:billing", "2026-12-24T17:00:00.000Z", "ok", null, null);
    const byDefault = await sample(visit, withPayments);
    expect(byDefault.sample.pages_without_node).toBe("unknown");
    expect(byDefault.rows.find((r) => r.id === "account:nous:nousresearch.com")).toMatchObject({ state: "unknown" });
    const own = await sample(visit, withPayments, () => ["--pages-without-node", "own"]);
    expect(own.sample.pages_without_node).toBe("own");
    expect(own.rows.find((r) => r.id === "account:nous:nousresearch.com")).toMatchObject({ state: "ok", looked_at: "2026-12-24T17:00:00.000Z" });
    const bad = spawnSync("node", [resolve("scripts/this-machine-sample.mjs"), "--config", "x", "--store", "y", "--pages-without-node", "maybe"], { encoding: "utf8" });
    expect(bad.status).toBe(2);
  });

  it("N3: --holds reads only identities.<name>.holder of a GET /api/holds file: who has a profile, a seat, the payments job; an own or an expired hold is nobody else's", { timeout: 60_000 }, async () => {
    const answer = await sample(
      (dir) =>
        writeFileSync(
          join(dir, "holds.json"),
          JSON.stringify({
            enabled: true,
            node: "mini",
            identities: {
              newyorker: { holder: "linuxbox", holdUntil: "2026-12-24T19:00:00.000Z", token: "xxxxr-read-this-token" },
              "seat-chatgpt": { holder: "linuxbox", holdUntil: "2026-12-24T19:00:00.000Z" },
              "job-payments": { holder: "linuxbox", holdUntil: "2026-12-24T19:00:00.000Z" },
              "seat-claude": { holder: "mini", holdUntil: "2026-12-24T19:00:00.000Z" },
              "seat-gemini": { holder: "linuxbox", holdUntil: "2026-12-24T12:00:00.000Z" },
            },
          }),
        ),
      (d) => {
        d.profiles = [d.profiles[0], { id: "newyorker", class: "subs", cdp_port: 7714, domains: ["newyorker.com"], keepalive: { every: "3d", url: "https://www.newyorker.com/" } }];
        d.payments = { pages: ["nous:billing"] };
      },
      (dir) => ["--holds", join(dir, "holds.json")],
    );
    expect(answer.held_basis).toBe("holds_file");
    expect(answer.sample.held_basis).toBe("holds_file");
    const by = (id: string) => answer.rows.find((r) => r.id === id);
    expect(by("sign-in:newyorker")).toMatchObject({ needed_when: "linuxbox" });
    expect(by("seat:chatgpt.com")).toMatchObject({ needed_when: "linuxbox" });
    expect(by("seat:gemini.google.com")).toMatchObject({ needed_when: null });
    expect(by("seat:claude.ai")).toMatchObject({ needed_when: null });
    expect(by("account:nous:nousresearch.com")).toMatchObject({ needed_when: "linuxbox" });
    expect(JSON.stringify(answer)).not.toContain("xxxxr-read-this-token");
  });
});

describe("the manager's four rounds, in the look", () => {
  it("W1: what the other node holds is needed only when it is off, for the seats (`seat-<site>`) and the account pages (`job-payments`) as for profiles; the extension is needed either way", () => {
    const heldBy = { "seat-chatgpt": "mini", "seat-gemini": "mini", "seat-claude": "mini", "job-payments": "mini" };
    const pages = [{ pageId: "nous:billing", lastAt: ago(HOUR), code: "ok", node: "linuxbox" }];
    const look = looked(facts({ heldBy, pages }, (doc) => (doc.payments = { pages: ["nous:billing"] })));
    for (const site of SEAT_SITES) expect(row(look, `seat:${site}`).needed_when, site).toBe("mini");
    expect(row(look, "account:nous:nousresearch.com")).toMatchObject({ needed_when: "mini", state: "ok" });
    expect(row(look, "system:extension").needed_when).toBeNull();
    // Not held: needed here.
    const plain = looked(facts({ pages }, (doc) => (doc.payments = { pages: ["nous:billing"] })));
    expect(row(plain, "seat:claude.ai").needed_when).toBeNull();
    // The seat that is signed out on linuxbox while the mini holds it: still missing, counted by itself, not for the owner.
    const out = looked(facts({ heldBy }));
    expect(row(out, "seat:claude.ai")).toMatchObject({ state: "missing", needed_when: "mini" });
    expect(out.counts.only_if_other_off).toBeGreaterThanOrEqual(2);
    expect(out.counts.for_you).toBe(plain.counts.for_you - 1);
    // After every row of the owner's own, before the manager's.
    const group = out.rows.map((r) => (r.for_you ? (r.needed_when ? 1 : 0) : 2));
    expect(group).toEqual([...group].sort((a, b) => a - b));
  });

  it("F2: a profile without a sentence of its own is said by what the config reads through it, the front page and Local news; the general line only for the rest", () => {
    const withSources = (doc: any) => {
      doc.profiles.push(
        { id: "statnews", class: "subs", cdp_port: 7717, domains: ["statnews.com"], keepalive: { every: "3d", url: "https://www.statnews.com/" } },
        { id: "bizjournals", class: "subs", cdp_port: 7718, domains: ["bizjournals.com"], keepalive: { every: "3d", url: "https://www.bizjournals.com/" } },
        { id: "substack", class: "subs", cdp_port: 7719, domains: ["substack.com"], keepalive: { every: "3d", url: "https://substack.com/" } },
      );
      doc.front_page = { api_key: "env:TH1_FP_KEY", sources: [{ id: "stat", label: "STAT", profile: "statnews", url: "https://www.statnews.com/" }] };
      doc.pages = [{ id: "localnews", path: "/localnews", label: "Local news", sources: [{ id: "bbj", label: "Baltimore Business Journal", profile: "bizjournals", url: "https://www.bizjournals.com/baltimore/" }] }];
    };
    const look = looked(facts({}, withSources));
    expect(row(look, "sign-in:statnews").fails).toBe("STAT stories on the front page.");
    expect(row(look, "sign-in:bizjournals").fails).toBe("Baltimore Business Journal stories on Local news.");
    expect(row(look, "sign-in:substack").fails).toBe("Substack pages that need its sign-in are empty or refused on this machine.");
    // A sentence of its own still comes first.
    expect(profileFails("wired", "WIRED", ["x stories on the front page"])).toBe(PROFILE_FAILS["wired"]);
  });
});

describe("what must not be in it", () => {
  it("P1: no value, address, login, port or path: a made-up fixture full of them comes out clean", () => {
    const look = looked(facts({}, (doc) => {
      doc.daemon.notify = { kind: "ntfy", enabled: true, url: "env:NOTIFY_URL" };
      doc.daemon.dashboard_url = "http://100.101.102.103:7700/ui/";
      doc.profiles[1].secrets = { username: "env:TH1_NYT_USER", password: "env:TH1_NYT_PASSWORD" };
      doc.chrome_binary = "/Users/someone/Applications/Chrome";
    }));
    const text = JSON.stringify(allRows(look.facts));
    expect(privacyLeaks(text)).toEqual([]);
    for (const bad of ["100.101.102.103", "7700", "ntfy.sh", "private-topic", "someone"]) expect(text, `the output has ${bad}`).not.toContain(bad);
    expect(text).toContain("TH1_NYT_USER");
  });

  it("P2: it changes nothing it is given", () => {
    const given = facts();
    const frozen = JSON.stringify({ ...given, config: undefined });
    lookAtMachine(given);
    expect(JSON.stringify({ ...given, config: undefined })).toBe(frozen);
  });
});

describe("the route", () => {
  it("R1: answers the rows at /api/this-machine without caching, and is not a reader's route", async () => {
    const app = Fastify();
    registerThisMachineRoute(app, { look: () => looked(facts()) });
    const answer = await app.inject({ method: "GET", url: "/api/this-machine" });
    expect(answer.statusCode).toBe(200);
    expect(answer.headers["cache-control"]).toBe("no-store");
    const body = answer.json() as ReturnType<typeof lookAtMachine>;
    expect(body.node).toBe("linuxbox");
    expect(body.rows.length).toBeGreaterThan(5);
    expect(Object.keys(body.rows[0]!).sort()).toEqual(["fails", "for_you", "id", "kind", "looked_at", "needed_when", "read_instead", "reason", "seen_in", "since", "state", "what", "who"]);
    expect(body.counts.ok + body.counts.for_you + body.counts.for_manager + body.counts.not_known + body.counts.only_if_other_off + body.counts.not_here).toBe(body.rows.length);
    expect(body.rows.some((r) => r.state === "not_needed")).toBe(false);
    expect(readerRoute("GET", "/api/this-machine")).toBe(false);
  });

  it("R2: what is missing comes first, then what is not known, then what works, then what is not needed", () => {
    const mine = looked(facts()).rows.filter((r) => r.for_you).map((r) => r.state);
    const order = { missing: 0, unknown: 1, ok: 2, not_here: 3, not_needed: 4 } as const;
    expect(mine.map((s) => order[s])).toEqual([...mine.map((s) => order[s])].sort((a, b) => a - b));
  });
});

describe("the sample script (for the owner's mockup)", () => {
  it("X1: renders the rows of a config and a copy of the store by the route's own code, and refuses a store that looks live", async () => {
    const dir = mkdtempSync(join(tmpdir(), "th1-sample-"));
    try {
      const doc = baseConfig() as any;
      doc.node = "linuxbox";
      writeFileSync(join(dir, "profiles.yaml"), yaml(doc));
      const made = new Store(join(dir, "made.sqlite"));
      await made.backupTo(join(dir, "copy.sqlite"));
      made.close();
      const out = execFileSync("node", [resolve("scripts/this-machine-sample.mjs"), "--config", join(dir, "profiles.yaml"), "--store", join(dir, "copy.sqlite"), "--now", "2026-12-24T18:00:00Z"], { encoding: "utf8" });
      const answer = JSON.parse(out) as ReturnType<typeof lookAtMachine>;
      expect(answer.node).toBe("linuxbox");
      expect(answer.rows.map((r) => r.id)).toContain("seat:claude.ai");
      expect(privacyLeaks(out)).toEqual([]);
      // A store with a write-ahead file beside it is the daemon's own: refused, not opened.
      writeFileSync(join(dir, "copy.sqlite-wal"), "");
      const refused = spawnSync("node", [resolve("scripts/this-machine-sample.mjs"), "--config", join(dir, "profiles.yaml"), "--store", join(dir, "copy.sqlite")], { encoding: "utf8" });
      expect(refused.status).toBe(2);
      expect(refused.stdout).toBe("");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the registry's look at the extension", () => {
  it("G1: remembers when a browse call last found the browser and when one last did not, and since when it has not; a time, never the reason", () => {
    const store = new Store(":memory:");
    const registry = new Registry({ config: config(), store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700 } as ConstructorParameters<typeof Registry>[0]);
    expect(registry.extensionLook()).toEqual({ reachedAt: null, lostAt: null, lostSince: null });
    registry.noteBrowseDevice({ detail: "a made-up reason with /Users/someone/x" });
    const lost = registry.extensionLook();
    expect(lost.reachedAt).toBeNull();
    expect(lost.lostAt).toBe(lost.lostSince);
    expect(JSON.stringify(lost)).not.toContain("someone");
    registry.noteBrowseDevice(null);
    const back = registry.extensionLook();
    expect(back.reachedAt).not.toBeNull();
    expect(back.lostSince).toBeNull();
    expect(back.lostAt).toBe(lost.lostAt);
    store.close();
  });
});
