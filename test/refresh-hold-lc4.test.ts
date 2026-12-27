/** Card LC4: when a pass's renewal is held for the owner, and what a daemon that starts on migration 087 already knows of it. (Two nodes: profile-identities-p3.test.ts.) */
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { renewalHeld } from "../src/recipes/renewal-hold.ts";
import { MIGRATIONS } from "../src/store/schema.ts";
import { Store } from "../src/store/index.ts";
import { GRANTED_ELSEWHERE } from "../src/recipes/bcpl-wsj.ts";

const NOW = Date.parse("2026-12-24T22:43:00Z");
const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();

describe("a renewal held for the owner", () => {
  const held = (ran_at: string | null, held_since: string | null, cleared_at: string | null = null, own?: string) => renewalHeld({ ran_at, held_since, cleared_at }, own);
  it("stands from the stop until a later good run", () => {
    expect(held(ago(20), ago(12))).toBe(true);
    expect(held(null, ago(12))).toBe(true);
    expect(held(ago(6), ago(12))).toBe(false);
    expect(held(ago(20), null)).toBe(false);
  });
  it("or until the owner's later word, this node's or the other's", () => {
    expect(held(ago(20), ago(12), null, ago(6))).toBe(false);
    expect(held(ago(20), ago(12), ago(6))).toBe(false);
    expect(held(ago(20), ago(12), ago(14), ago(6))).toBe(false);
    expect(held(ago(20), ago(12), ago(14), ago(13))).toBe(true);
  });
  it("counts equal times, and a word nobody can read, as held", () => {
    expect(held(ago(12), ago(12))).toBe(true);
    expect(held(ago(20), ago(12), ago(12))).toBe(true);
    expect(held(ago(20), ago(12), null, "yesterday")).toBe(true);
  });
});

describe("the store's row", () => {
  it("keeps the later of each time, and a good run apart from the failures after it", () => {
    const store = new Store(":memory:");
    store.setKeepalive({ profile: "bcpl", mode: "recipe", last_at: ago(20), last_result: "ok", next_at: ago(14), expires_at: ago(-10) });
    store.setKeepalive({ profile: "bcpl", mode: "recipe", last_at: ago(8), last_result: "error", next_at: null, expires_at: ago(-10) });
    store.setRefreshHold("bcpl", { held_since: ago(12) });
    store.setRefreshHold("bcpl", { held_since: ago(15), cleared_at: ago(11) });
    store.setRefreshGood("bcpl", ago(30), ago(24), null);
    expect(store.refreshHold("bcpl")).toEqual({ ran_at: ago(20), next_due: ago(14), expires_at: ago(-10), held_since: ago(12), local_held_since: null, cleared_at: ago(11) });
    expect(store.refreshHold("pgcmls").held_since).toBeNull();
  });
});

describe("migration 087", () => {
  const filled = (keepalive: [string | null, string | null, string | null], events: [string, string, string][]) => {
    const db = new DatabaseSync(":memory:");
    const upTo = MIGRATIONS.findIndex((m) => m.name === "087-refresh-hold");
    for (const migration of MIGRATIONS.slice(0, upTo)) db.exec(migration.sql);
    db.prepare("INSERT INTO keepalive_state (profile, mode, last_at, last_result, next_at, expires_at) VALUES ('bcpl', 'recipe', ?, ?, ?, NULL)").run(...keepalive);
    for (const [at, level, msg] of events) db.prepare("INSERT INTO events (at, level, profile, type, msg) VALUES (?, ?, 'bcpl', 'refresh.completed', ?)").run(at, level, msg);
    db.exec(MIGRATIONS[upTo]!.sql);
    const row = db.prepare("SELECT ran_at, next_due, held_since, cleared_at FROM refresh_hold WHERE profile = 'bcpl'").get() as unknown as Parameters<typeof renewalHeld>[0];
    return { row: { ...row }, held: renewalHeld(row, undefined) };
  };
  const stop = (words: string) => `bcpl-wsj stopped at entitlement: ${GRANTED_ELSEWHERE}: 0 of 9; ${words}; nothing sent to WSJ (12ms)`;
  it("takes a good pass's times from its row", () => {
    expect(filled([ago(2), "ok", ago(-4)], [[ago(2), "info", "bcpl-wsj: the pass holds"]])).toEqual({ row: { ran_at: ago(2), next_due: ago(-4), held_since: null, cleared_at: null }, held: false });
  });
  it("keeps a hold that stands when the daemon is updated, from the stop that began it", () => {
    const events: [string, string, string][] = [
      [ago(20), "info", "bcpl-wsj: the pass holds"], [ago(12), "warn", stop("renewal held from now")],
      [ago(6), "warn", stop("renewal held until hand_off_cleared_at is set")], [ago(1), "warn", "bcpl-wsj stopped at catalog-login: could not open"],
    ];
    expect(filled([ago(1), "error", null], events)).toEqual({ row: { ran_at: ago(20), next_due: null, held_since: ago(12), cleared_at: null }, held: true });
    expect(filled([ago(0), "ok", ago(-6)], [...events, [ago(0), "info", "bcpl-wsj: renewed"]]).held).toBe(false);
  });
});
